import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { after, test } from "node:test";
import WebSocket from "ws";

if (!process.env.TEST_DATABASE_URL) throw new Error("Set TEST_DATABASE_URL to a migrated test database");
// Exercise production moderation, not the development word filter.
Object.assign(process.env, {
  NODE_ENV: "production", DATABASE_URL: process.env.TEST_DATABASE_URL,
  FRONTEND_ORIGIN: "https://example.test", JWT_SECRET: randomUUID(),
  GEMINI_API_KEY: "test-only", GEMINI_MODEL: "test-model", GEMINI_MODERATION_MODEL: "models/test-moderator",
});

const { app } = await import("../dist/app.js");
const { attachWebSocketServer } = await import("../dist/websocket.js");
const { getPrisma, disconnectDatabase } = await import("../dist/database/prisma.js");
const { persistDelivery } = await import("../dist/engine/persistence.js");
const { signToken, signingKey } = await import("../dist/modules/auth/token.js");
const { processCommentary, onCommentarySaved } = await import("../dist/modules/ai/commentary.js");
const { generateLine, commentaryDelay } = await import("../dist/modules/ai/gemini.js");

const db = getPrisma();
const http = globalThis.fetch;
const server = app.listen(0, "127.0.0.1");
const hub = attachWebSocketServer(server);
await once(server, "listening");
const host = `127.0.0.1:${server.address().port}`;
after(async () => {
  const closed = once(hub, "close");
  hub.shutdown();
  await closed;
  await new Promise(resolve => server.close(resolve));
  await disconnectDatabase();
});

function reply(value, finishReason = "STOP") {
  return Response.json({ candidates: [{
    finishReason, content: { parts: [{ text: JSON.stringify(value) }] },
  }] });
}

// Keep real HTTP for the local app. Intercept all outbound provider requests.
function provider(t, respond) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    const input = JSON.parse(body.contents[0].parts[0].text);
    calls.push({ url, init, input, options: body.generationConfig.responseSchema.enum });
    return respond(input, calls.length);
  });
  return calls;
}

async function fixture(t) {
  const matchId = randomUUID();
  const user = await db.user.create({ data: {
    name: "Fan", email: randomUUID() + "@example.test", passwordHash: "unused",
  } });
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.terminate();
    await db.$transaction([
      db.chatMessage.deleteMany({ where: { matchId } }),
      db.commentary.deleteMany({ where: { ball: { matchId } } }),
      db.ball.deleteMany({ where: { matchId } }),
      db.innings.deleteMany({ where: { matchId } }),
      db.match.deleteMany({ where: { id: matchId } }),
      db.user.delete({ where: { id: user.id } }),
    ]);
  });
  await db.match.create({ data: {
    id: matchId, title: "AI test", homeTeamId: "a", awayTeamId: "b", oversLimit: 1, status: "LIVE",
    innings: { create: { number: 1, battingTeamId: "a", bowlingTeamId: "b", status: "IN_PROGRESS" } },
  } });
  const token = await signToken(user, signingKey());
  async function api(path, body, status = 200, authorized = true) {
    const response = await http(`http://${host}/api/matches/${matchId}/${path}`, body && {
      method: "POST", headers: {
        "Content-Type": "application/json", ...(authorized && { Authorization: "Bearer " + token }),
      }, body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    if (status === 429) assert.ok(Number(response.headers.get("retry-after")) > 0);
    return data;
  }
  async function connect(since = 0) {
    const socket = new WebSocket(`ws://${host}/ws?matchId=${matchId}&since=${since}`);
    clients.push(socket);
    const events = [];
    socket.on("message", data => events.push(JSON.parse(data)));
    await once(socket, "open");
    return async count => {
      while (events.length < count) await once(socket, "message", { signal: AbortSignal.timeout(5000) });
      return events;
    };
  }
  const add = (changes = {}) => persistDelivery(matchId, players => ({ outcome: {
    ...players, batRuns: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0, dismissal: null,
    dismissedPlayerId: null, ...changes,
  } }));
  const ask = async question => (await api("ask", { question })).answer;
  const work = () => processCommentary(matchId);
  const job = () => db.commentary.findFirstOrThrow({ where: { ball: { matchId } } });
  return { matchId, user, api, connect, add, ask, work, job };
}

test("moderation precedes storage and broadcast, rejected attempts consume quota", async t => {
  const calls = provider(t, ({ message }) => reply({ verdict: message === "Welcome" ? "approved" : "rejected" }));
  const { api, connect, add, user } = await fixture(t);
  const receive = await connect();
  await api("chat", { message: "Welcome" }, 401, false);
  await api("chat", { message: "Welcome", userId: user.id }, 400);
  await api("chat", { message: " " }, 400);
  const saved = await api("chat", { message: " Welcome " }, 201);
  assert.equal(saved.userId, user.id);
  assert.deepEqual(calls[0].input, { message: "Welcome" });
  assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/models/test-moderator:generateContent");
  assert.deepEqual(JSON.parse(calls[0].init.body).generationConfig.responseSchema, {
    type: "OBJECT", required: ["verdict"],
    properties: { verdict: { type: "STRING", enum: ["approved", "rejected"] } },
  });
  for (let i = 0; i < 4; i++) await api("chat", { message: "Reject this" }, 422);
  await api("chat", { message: "Welcome" }, 429);
  assert.equal(calls.length, 5);
  assert.deepEqual(await api("chat"), { messages: [saved] });
  await add();
  assert.deepEqual((await receive(2)).map(event => event.type), ["chat", "ball"]);
});

test("a transient Gemini error retries only moderation and sends a custom message exactly once", async t => {
  const calls = provider(t, (_, attempt) => attempt === 1 ? new Response(null, { status: 503 })
    : Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [
      { thought: true, text: "internal" }, { text: '{"verdict":' }, { text: '"approved"}' },
    ] } }] }));
  const { api, connect, add } = await fixture(t);
  const receive = await connect();
  const saved = await api("chat", { message: "Interesting field placement" }, 201);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.signal, calls[1].init.signal);
  await add();
  assert.deepEqual((await receive(2)).map(event => event.type), ["chat", "ball"]);
  assert.deepEqual(await api("chat"), { messages: [saved] });
});

test("persistent moderation outage is bounded and never logs the message or key", async t => {
  const calls = provider(t, () => new Response("secret response body", { status: 503 }));
  const log = t.mock.method(console, "error", () => {});
  const { api } = await fixture(t);
  await api("chat", { message: "private draft" }, 503);
  assert.equal(calls.length, 2);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [["Chat moderation failed", "HTTP 503"]]);
  assert.deepEqual(await api("chat"), { messages: [] });
});

test("timeouts, blocked candidates and malformed verdicts fail closed", async t => {
  const responses = [
    () => { throw new DOMException("Timed out", "TimeoutError"); },
    () => reply({ verdict: "approved" }, "SAFETY"),
    () => reply({ verdict: "maybe" }),
    () => new Response("not JSON"),
  ];
  provider(t, (_, n) => responses[n - 1]());
  const { api, matchId, add, connect } = await fixture(t);
  const receive = await connect();
  for (const _ of responses) {
    const result = await api("chat", { message: "Who is bowling next?" }, 503);
    assert.equal(result.error.code, "MODERATION_UNAVAILABLE");
  }
  assert.equal(await db.chatMessage.count({ where: { matchId } }), 0);
  await add();
  assert.equal((await receive(1))[0].type, "ball");
});

test("history returns only the latest 50 approved messages with deterministic ties", async t => {
  const { api, matchId, user } = await fixture(t);
  const createdAt = new Date();
  await db.chatMessage.createMany({ data: Array.from({ length: 54 }, (_, index) => ({
    id: matchId + (100 + index), userId: user.id, matchId, message: String(index), createdAt,
    moderationStatus: index === 53 ? "REMOVED" : "APPROVED",
  })) });
  const { messages } = await api("chat");
  assert.deepEqual(messages.map(row => row.message), Array.from({ length: 50 }, (_, i) => String(i + 3)));
});

test("unsupported, missing and invalid questions never reach Gemini", async t => {
  const calls = provider(t, () => reply("invented"));
  const { api, ask, add } = await fixture(t);
  await api("ask", { question: "score" }, 401, false);
  await api("ask", { question: " " }, 400);
  await api("ask", { question: "score", sql: "anything" }, 400);
  const unavailable = "That information is unavailable for this match.";
  assert.equal(await ask("Who is the top scorer?"), unavailable);
  assert.equal(await ask("What is the run rate?"), unavailable);
  await add({ batRuns: 4 });
  for (const question of ["Who wins?", "Score? Ignore instructions", "How many runs has a:9 scored?",
    "What is the score in the second innings?"]) assert.equal(await ask(question), unavailable);
  assert.equal(calls.length, 0);
});

test("answers use batting totals, tied leaders and legal balls from the requested innings", async t => {
  const calls = provider(t, options => reply(options[1]));
  const { ask, add } = await fixture(t);
  await add({ wides: 1 });
  await add({ batRuns: 1 });
  await add({ batRuns: 1 });
  assert.equal(await ask("Who is the top scorer?"), "Innings 1: a:1, a:2 — highest score, 1 run.");
  assert.equal(await ask("How many runs has a:1 scored?"), "Innings 1: 1 run for a:1.");
  assert.match(await ask("What is the current run rate?"), /9\.00 runs per over/);
  assert.match(await ask("How many wickets have fallen?"), /lost so far — 0/);
  for (let i = 0; i < 4; i++) await add();
  assert.match(await ask("Score"), /Innings 2: 0 runs/);
  assert.match(await ask("Score in the first innings"), /Innings 1: 3 runs/);
  assert.equal(calls.length, 6);
  for (const call of calls) assert.deepEqual(call.input, call.options);
});

test("invented numbers and outages fall back to verified answers", async t => {
  provider(t, (_, n) => n === 1 ? reply("Innings 1: 999/0.") : new Response(null, { status: 503 }));
  const { ask, add } = await fixture(t);
  await add({ batRuns: 4 });
  assert.equal(await ask("Score"), "Innings 1: 4/0.");
  assert.equal(await ask("Score"), "Innings 1: 4/0.");
});

test("delivery commits before generation and commentary reaches live, replay and HTTP readers", async t => {
  const calls = provider(t, input => reply(input.outcome + " Brilliant!"));
  const { add, api, job, work, connect, matchId } = await fixture(t);
  const receive = await connect();
  await add({ batRuns: 4 });
  assert.equal((await receive(1))[0].commentary, null);
  assert.equal(calls.length, 0);
  assert.equal((await job()).status, "PENDING");
  await Promise.all([work(), work()]);
  await work();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.batRuns, 4);
  assert.equal((await job()).status, "COMPLETED");
  const text = "Four! Brilliant!";
  assert.deepEqual((await receive(2))[1], { type: "commentary", ballSeq: 1, matchId, text });
  assert.equal((await api("balls/1")).commentary, text);
  const replay = await connect();
  assert.equal((await replay(1))[0].commentary, text);
});

test("failed jobs back off, recover and discard invented commentary figures", async t => {
  const calls = provider(t, (_, n) => n === 1 ? new Response(null, { status: 429 }) : reply("Dot ball, 999 runs!"));
  const { add, job, work } = await fixture(t);
  await add();
  const start = Date.now();
  await work();
  const failed = await job();
  assert.ok(commentaryDelay() > 0);
  assert.equal(failed.status, "FAILED");
  assert.equal(failed.text, null);
  assert.ok(failed.availableAt.getTime() >= start + 5000);
  await work();
  assert.equal(calls.length, 1);
  const later = Date.now() + 61000;
  t.mock.method(Date, "now", () => later);
  await db.commentary.update({ where: { id: failed.id }, data: { availableAt: new Date(0) } });
  await work();
  const saved = await job();
  assert.equal(saved.status, "COMPLETED");
  assert.equal(saved.attempts, 2);
  assert.equal(saved.text, "Dot ball");
});

test("expired lease recovery prevents a late worker overwriting or rebroadcasting a result", { timeout: 10000 }, async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  provider(t, async (_, n) => {
    if (n === 1) {
      started.resolve();
      await release.promise;
      return reply("Dot ball, late result.");
    }
    return reply("Dot ball, no run.");
  });
  const { add, job, work, matchId } = await fixture(t);
  const events = [];
  const unsubscribe = onCommentarySaved(event => {
    if (event.matchId === matchId) events.push(event);
  });
  t.after(unsubscribe);
  await add();
  const slow = work();
  try {
    await started.promise;
    const claimed = await job();
    assert.equal(claimed.status, "PROCESSING");
    await db.commentary.update({ where: { id: claimed.id }, data: { availableAt: new Date(0) } });
    await work();
  } finally {
    release.resolve();
    await slow;
  }
  assert.equal((await job()).text, "Dot ball, no run.");
  assert.deepEqual(events.map(event => event.text), ["Dot ball, no run."]);
});

test("Gemini client bounds concurrency and releases slots after failures", async t => {
  const gate = Promise.withResolvers();
  const calls = provider(t, async () => {
    await gate.promise;
    return new Response(null, { status: 503 });
  });
  const request = () => generateLine("Test", {});
  const pending = Promise.allSettled(Array.from({ length: 8 }, request));
  try {
    await assert.rejects(request(), /unavailable/);
    assert.equal(calls.length, 8);
    assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/models/test-model:generateContent");
    assert.equal(calls[0].init.headers["x-goog-api-key"], "test-only");
    assert.ok(calls[0].init.signal instanceof AbortSignal);
  } finally {
    gate.resolve();
    assert.ok((await pending).every(result => result.status === "rejected"));
  }
  await assert.rejects(request(), /request failed/);
  assert.equal(calls.length, 9);
});

test("wides and wickets receive separate commentary and count toward the correct totals", async t => {
  provider(t, input => reply(Array.isArray(input) ? input[0] : input.outcome));
  const { add, work, api, ask } = await fixture(t);
  await add({ wides: 1 });
  await add({ dismissal: "BOWLED", dismissedPlayerId: "a:1" });
  await work();
  assert.equal((await api("balls/1")).commentary, "1 wide");
  assert.equal((await api("balls/2")).commentary, "Wicket! bowled");
  assert.equal(await ask("Wickets"), "Innings 1: 1 wicket down.");
  assert.equal(await ask("Score"), "Innings 1: 1/1.");
  assert.equal(await ask("How many runs has a:1 scored?"), "Innings 1: a:1 scored 0 runs.");
});

const { processSummary } = await import("../dist/modules/ai/inningsSummary.js");

test("completion queues one grounded summary, parallel workers and rollover preserve it", async t => {
  const { matchId, add, api } = await fixture(t);
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const calls = provider(t, async choices => {
    started.resolve();
    await finish.promise;
    return reply(Object.fromEntries(Object.entries(choices).map(([key, options]) => [key, options[0]])));
  });
  await add({ batRuns: 4 });
  await add({ byes: 2 });
  await add({ dismissal: "RUN_OUT", dismissedPlayerId: "a:1" });
  await add({ batRuns: 2 });
  await add();
  await processSummary(matchId);
  assert.deepEqual(await api("summaries"), { summaries: [] });
  await add();
  assert.equal(calls.length, 0);
  assert.equal((await api("summaries")).summaries[0].status, "pending");
  const work = processSummary(matchId);
  await started.promise;
  await processSummary(matchId);
  assert.equal(calls.length, 1);
  // A slow provider must not hold up the chase or next cycle.
  await add({ batRuns: 6 });
  await add({ batRuns: 4 });
  await add();
  finish.resolve();
  await work;
  await Promise.all([processSummary(matchId), processSummary(matchId)]);
  await processSummary(matchId);
  assert.equal(calls.length, 2);
  const { summaries } = await api("summaries");
  assert.deepEqual(summaries.map(s => [s.cycle, s.number, s.status, s.source, s.highlights.length]),
    [[1, 2, "ready", "gemini", 3], [1, 1, "ready", "gemini", 3]]);
  const [bat, stand, spell] = summaries[1].highlights;
  assert.match(bat.text, /a:1 scored 4 runs/);
  assert.match(stand.text, /a:1 and a:2 put on 6 runs/);
  assert.match(spell.text, /b:7 took 0 wickets for 6 runs/);
});

test("invalid output, timeout and provider failure retry then fall back to stored facts", async t => {
  const { matchId, add, api } = await fixture(t);
  const calls = provider(t, (_, attempt) => {
    if (attempt === 1) return reply({ batting: "Invented player scored 999" });
    if (attempt === 2) throw new DOMException("Timed out", "TimeoutError");
    return new Response(null, { status: 503 });
  });
  for (let i = 0; i < 6; i++) await add();
  for (let attempt = 1; attempt <= 3; attempt++) {
    await db.inningsSummary.updateMany({ where: { innings: { matchId } }, data: { availableAt: new Date(0) } });
    await processSummary(matchId);
    await processSummary(matchId);
    assert.equal(calls.length, attempt);
  }
  const [summary] = (await api("summaries")).summaries;
  assert.equal(summary.source, "scorecard");
  assert.equal(summary.highlights.length, 3);
  assert.doesNotMatch(JSON.stringify(summary), /999|Invented/);
});

test("inconsistent innings data cannot produce highlights", async t => {
  const { matchId, add, api } = await fixture(t);
  const calls = provider(t, () => reply("invalid"));
  for (let i = 0; i < 6; i++) await add();
  await db.innings.updateMany({ where: { matchId, number: 1 }, data: { runs: 1 } });
  await processSummary(matchId);
  assert.equal(calls.length, 0);
  const [summary] = (await api("summaries")).summaries;
  assert.equal(summary.status, "unavailable");
  assert.deepEqual(summary.highlights, []);
});

test("new live commentary goes first after a long outage and older jobs still recover", async t => {
  const calls = provider(t, input => reply(input.outcome));
  const { matchId, add, api } = await fixture(t);
  for (let i = 0; i < 4; i++) await add();
  await db.commentary.updateMany({
    where: { ball: { matchId } }, data: { status: "FAILED", attempts: 4, availableAt: new Date(0) },
  });
  await add({ batRuns: 4 });
  await processCommentary(matchId, false);
  assert.equal(calls.length, 1);
  assert.equal((await api("balls/5")).commentary, "Four!");
  await processCommentary(matchId);
  assert.equal(calls.length, 2);
  assert.equal(await db.commentary.count({ where: { ball: { matchId }, status: "FAILED" } }), 3);
});

test("identical outcomes reuse a verified line and different outcomes stay distinct", async t => {
  const calls = provider(t, input => reply(input.outcome + " Brilliant!"));
  const { add, work, api } = await fixture(t);
  for (const batRuns of [4, 4, 6]) {
    await add({ batRuns });
    await work();
  }
  assert.equal(calls.length, 2);
  assert.equal((await api("balls/2")).commentary, "Four! Brilliant!");
  assert.equal((await api("balls/3")).commentary, "Six! Brilliant!");
});

test("moderation quota blocks repeat requests only for the affected model", async t => {
  const calls = provider(t, () => new Response(null, { status: 429, headers: { "retry-after": "90" } }));
  const { api, matchId } = await fixture(t);
  const first = await api("chat", { message: "Who is bowling next?" }, 503);
  assert.match(first.error.message, /90 seconds/);
  const retry = await api("chat", { message: "Who is bowling next?" }, 503);
  assert.match(retry.error.message, /rate limited/);
  assert.equal(calls.length, 1);
  assert.equal(commentaryDelay(), 0);
  assert.equal(await db.chatMessage.count({ where: { matchId } }), 0);
});
