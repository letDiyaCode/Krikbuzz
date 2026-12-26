import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import express from "express";

if (!process.env.TEST_DATABASE_URL) throw new Error("Set TEST_DATABASE_URL to an isolated migrated test database");
Object.assign(process.env, {
  NODE_ENV: "production", FRONTEND_ORIGIN: "https://example.test", JWT_SECRET: randomUUID(),
  GEMINI_API_KEY: "test-only", DATABASE_URL: process.env.TEST_DATABASE_URL,
});
const { getPrisma, disconnectDatabase } = await import("../dist/database/prisma.js");
const { signToken, signingKey } = await import("../dist/modules/auth/token.js");
const { liveRoutes } = await import("../dist/modules/sportscore/live.js");
const { errorHandler } = await import("../dist/middleware/errorHandler.js");

test("live rooms moderate and isolate messages, ground answers and close at stumps", async t => {
  const db = getPrisma();
  const user = await db.user.create({ data: { email: randomUUID() + "@example.test", name: "Fan", passwordHash: "unused" } });
  const token = await signToken(user, signingKey());
  const game = { id: "first", status: "live", teams: [{ name: "Australia", score: "228/10" }] };
  const server = express().use(express.json(), liveRoutes({
    discover: async () => ({ matches: [game, { ...game, id: "second" }] }),
    scorecard: async () => ({ game, innings: [] }),
  }), errorHandler).listen(0, "127.0.0.1");
  t.after(async () => {
    server.close();
    await db.user.delete({ where: { id: user.id } });
    await disconnectDatabase();
  });
  await once(server, "listening");
  const http = globalThis.fetch;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const body = JSON.parse(init.body);
    const options = body.generationConfig.responseSchema.enum;
    const input = JSON.parse(body.contents[0].parts[0].text);
    calls.push(input);
    const value = options ? options[0] : { verdict: input.message === "reject" ? "rejected" : "approved" };
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(value) }] } }] });
  });
  const api = (path, body) => http("http://127.0.0.1:" + server.address().port + path, {
    method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  assert.equal((await api("/first/chat", { message: "hello" })).status, 201);
  assert.equal((await api("/first/chat", { message: "reject" })).status, 422);
  assert.equal((await (await api("/first/chat")).json()).messages.length, 1);
  assert.deepEqual(await (await api("/second/chat")).json(), { messages: [] });
  assert.deepEqual(await (await api("/first/ask", { question: "Score?" })).json(), { answer: "Australia 228/10" });
  assert.equal(calls.length, 3);
  game.status = "inactive";
  assert.equal((await api("/first/chat")).status, 409);
  assert.equal((await api("/first/chat", { message: "hello" })).status, 409);
});

test("real predictions lock, score once after a verified over and stay isolated", async t => {
  const { predictionRoutes } = await import("../dist/modules/sportscore/predictions.js");
  const db = getPrisma();
  const fixtureId = randomUUID();
  const user = await db.user.create({ data: { email: randomUUID() + "@example.test", name: "Fan", passwordHash: "unused" } });
  const token = await signToken(user, signingKey());
  const balls = [1,0,1,1,1,0].map((runs, i) => ({ ball: i + 1, runs, extra: "" }));
  const overs = [{ over: 1, runs: 4, balls }];
  const game = { id: fixtureId, status: "live", label: "1st innings (home)", competition: "Super Smash",
    teams: [{ name: "Otago Volts", innings: [{ runs: 4, wickets: 0, overs: "1" }] }] };
  const provider = { scorecard: async () => ({ game, updated: new Date().toISOString(),
    commentary: [{ inning: 1, team: "Otago Volts", overs }] }) };
  const server = express().use(express.json(), predictionRoutes(provider), errorHandler).listen(0,"127.0.0.1");
  t.after(async () => {
    server.close();
    await db.sportScorePrediction.deleteMany({ where: { fixtureId } });
    await db.user.delete({ where: { id: user.id } });
    await disconnectDatabase();
  });
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/";
  const post = (over, auth = true) => fetch(url + fixtureId + "/predictions", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: auth ? "Bearer " + token : "" },
    body: JSON.stringify({ innings: 1, over, bucket: "6-10" }),
  });
  const board = async (id = fixtureId) => (await fetch(url + id + "/leaderboard")).json();
  assert.equal((await post(2, false)).status, 401);
  assert.equal((await post(1)).status, 409);
  const submissions = await Promise.all([post(2), post(2)]);
  assert.deepEqual(submissions.map(r => r.status).sort(), [201,409]);
  const second = { over: 2, runs: 6, balls: [{ ball: 1, runs: 2, extra: "WD" }, ...balls.slice(0,5)] };
  overs.push(second);
  assert.deepEqual(await board(), { waiting: true, leaderboard: [] });
  second.balls.push(balls[5]);
  const result = { waiting: false, leaderboard: [{ userId: user.id, name: user.name, rank: 1, points: 10 }] };
  assert.deepEqual(await board(), result);
  assert.deepEqual(await board(), result);
  assert.deepEqual(await board("another-game"), { waiting: false, leaderboard: [] });
});
