import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { generateVAPIDKeys, generateRequestDetails } from "web-push";
import { broker, freePort } from "./fixtures/redis.mjs";

if (!process.env.TEST_DATABASE_URL) throw new Error("Set TEST_DATABASE_URL to an isolated migrated test database");
const frontend = new URL("../../frontend/", import.meta.url);
const requireFrontend = createRequire(new URL("package.json", frontend));
const { chromium, expect } = requireFrontend("@playwright/test");

async function startFrontend(t, port, apiPort) {
  const next = requireFrontend.resolve("next/dist/bin/next");
  const options = { cwd: frontend, env: { ...process.env, NODE_ENV: "production",
    NEXT_PUBLIC_API_ORIGIN: `http://127.0.0.1:${apiPort}` } };
  const build = spawn(process.execPath, [next, "build"], { ...options, stdio: "inherit" });
  assert.equal((await once(build, "exit"))[0], 0);
  const child = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", String(port)],
    { ...options, stdio: ["ignore", "pipe", "inherit"] });
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  });
  await once(child, "spawn");
  for await (const line of createInterface({ input: child.stdout })) {
    if (line.includes("Ready in")) {
      child.stdout.resume();
      return;
    }
  }
  throw new Error("Next.js did not start");
}

// Replace only device services. Browser requests and WebSocket frames use the real servers.
function device(subscription) {
  let subscribed = false;
  Object.defineProperty(Notification, "permission", { get: () => "default" });
  Object.defineProperty(Notification, "requestPermission", { value: async () => "granted" });
  subscription.unsubscribe = async () => { subscribed = false; return true; };
  Object.defineProperty(PushManager.prototype, "getSubscription", { value: async () => subscribed ? subscription : null });
  Object.defineProperty(PushManager.prototype, "subscribe", { value: async () => {
    subscribed = true;
    return subscription;
  } });
  Object.defineProperty(window, "SpeechRecognition", { value: class {
    start() {
      this.onresult({ results: [{ isFinal: true, 0: { transcript: "What is the score in the first innings?" } }] });
    }
    abort() {}
  } });
  Object.defineProperty(window, "speechSynthesis", { value: {
    speak(line) { window.lastSpoken = line.text; }, cancel() {},
  } });
}

test("one remote wicket drives the live score, alerts, highlights, voice answer and offline recovery",
  { timeout: 150000 }, async t => {
    const uiPort = await freePort();
    const apiPort = await freePort();
    await startFrontend(t, uiPort, apiPort);
    const origin = `http://127.0.0.1:${uiPort}`;
    const redisPort = await freePort();
    const stopRedis = await broker(redisPort);
    const keys = generateVAPIDKeys();
    Object.assign(process.env, {
      DATABASE_URL: process.env.TEST_DATABASE_URL, NODE_ENV: "production", FRONTEND_ORIGIN: origin,
      REDIS_URL: `redis://127.0.0.1:${redisPort}`, JWT_SECRET: randomUUID(), GEMINI_API_KEY: "test-only",
      VAPID_SUBJECT: "mailto:test@example.org", VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey,
    });
    const { app } = await import("../dist/app.js");
    const { attachWebSocketServer } = await import("../dist/websocket.js");
    const { getPrisma, disconnectDatabase } = await import("../dist/database/prisma.js");
    const { processSummary } = await import("../dist/modules/ai/inningsSummary.js");
    const { processWickets } = await import("../dist/modules/notifications/worker.js");
    const db = getPrisma();
    const matchId = randomUUID();
    const email = `${matchId}@example.org`;
    const password = randomUUID();
    const server = createServer(app);
    const hub = attachWebSocketServer(server);
    const writer = fork(new URL("./fixtures/realtime-instance.mjs", import.meta.url));
    let browser;
    t.after(async () => {
      await browser?.close();
      if (writer.connected) {
        const exited = once(writer, "exit");
        writer.disconnect();
        await exited;
      }
      const closed = once(hub, "close");
      hub.shutdown();
      server.close();
      await closed;
      await stopRedis();
      try {
        await db.$transaction([
          db.prediction.deleteMany({ where: { matchId } }),
          db.chatMessage.deleteMany({ where: { matchId } }),
          db.commentary.deleteMany({ where: { ball: { matchId } } }),
          db.ball.deleteMany({ where: { matchId } }),
          db.innings.deleteMany({ where: { matchId } }),
          db.match.deleteMany({ where: { id: matchId } }),
          db.user.deleteMany({ where: { email } }),
        ]);
      } finally { await disconnectDatabase(); }
    });
    server.listen(apiPort, "127.0.0.1");
    await Promise.all([once(server, "listening"), once(writer, "message"),
      once(hub.bus.publisher, "ready"), once(hub.bus.subscriber, "ready")]);
    assert.equal(await db.wicketAlert.count(), 0, "Use an isolated database with no other push subscriptions");
    await db.match.create({ data: {
      id: matchId, title: "Mumbai vs Delhi", homeTeamId: "mumbai", awayTeamId: "delhi",
      status: "LIVE", oversLimit: 1, innings: { create: {
        number: 1, battingTeamId: "mumbai", bowlingTeamId: "delhi", status: "IN_PROGRESS",
      } },
    } });
    async function deliver(deliveries) {
      const done = once(writer, "message", { signal: AbortSignal.timeout(10000) });
      writer.send({ matchId, deliveries });
      assert.deepEqual((await done)[0], { ok: true });
    }

    let recaps = 0, moderationCalls = 0;
    const fetch = globalThis.fetch;
    t.mock.method(globalThis, "fetch", async (url, init) => {
      if (!String(url).startsWith("https://generativelanguage.googleapis.com/")) return fetch(url, init);
      const schema = JSON.parse(init.body).generationConfig.responseSchema;
      if (schema.properties?.verdict) {
        if (++moderationCalls === 1) return new Response(null, { status: 503 });
      } else if (schema.properties) recaps++;
      const value = schema.properties
        ? Object.fromEntries(Object.entries(schema.properties).map(([key, field]) => [key, field.enum[0]]))
        : schema.enum[0];
      return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(value) }] } }] });
    });

    browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined });
    const context = await browser.newContext();
    const page = await context.newPage();
    const button = name => page.getByRole("button", { name, exact: true });
    const endpoint = "https://fcm.googleapis.com/fcm/send/" + randomUUID();
    await page.addInitScript(device, { endpoint,
      keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString("base64url") } });
    await page.goto(`${origin}/matches/${matchId}`);
    await expect(page.getByText("Connected", { exact: true })).toBeVisible();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await button("Sign in").click();
    await button("New here? Create account").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Display name").fill("Bonus fan");
    await dialog.getByLabel("Email").fill(email);
    await dialog.getByLabel("Password", { exact: true }).fill(password);
    await dialog.getByRole("button", { name: "Create account" }).click();
    await button("Enable wicket alerts").click();
    await expect(button("Turn off wicket alerts")).toBeVisible();
    await button("0-5").click();
    await button("Submit prediction").click();
    await expect(page.getByText(/Prediction saved/)).toBeVisible();
    const chat = page.getByLabel("Chat message");
    await chat.fill("hello");
    await chat.press("Enter");
    await expect(page.getByRole("log").getByText("hello", { exact: true })).toHaveCount(1);
    assert.equal(moderationCalls, 2);
    await expect(chat).toHaveValue("");

    const channel = `krikbuzz:v1:match:${matchId}`;
    await expect.poll(async () => Number((await hub.bus.publisher.pubsub("NUMSUB", channel))[1])).toBe(1);
    const forwarded = t.mock.method(hub, "broadcast");
    await deliver([4, 0, 0, 0, 0, "W"]);
    await expect.poll(() => forwarded.mock.calls.map(call => call.arguments[0].seq)).toEqual([1, 2, 3, 4, 5, 6]);
    const board = page.getByRole("region", { name: "Scoreboard" });
    await expect(board).toContainText("4/1");
    const wicket = await db.ball.findUniqueOrThrow({ where: { matchId_seq: { matchId, seq: 6 } } });
    assert.equal(wicket.dismissal, "BOWLED");
    const pushes = [];
    async function send(sub, payload, options) {
      assert.equal(sub.endpoint, endpoint);
      assert.ok(generateRequestDetails(sub, payload, options).body.length);
      pushes.push(JSON.parse(payload));
    }
    await Promise.all([processWickets(send), processWickets(send), processSummary(matchId), processSummary(matchId)]);
    assert.equal(recaps, 1);
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].seq, wicket.seq);
    assert.match(pushes[0].body, /mumbai:1 out \(bowled\)/);
    assert.equal(pushes[0].matchId, matchId);
    assert.equal((await db.inningsSummary.count({ where: { innings: { matchId } } })), 1);
    const worker = context.serviceWorkers().find(sw => sw.url().endsWith("/sw.js"));
    const tag = await worker.evaluate(async payload => {
      let shown;
      self.registration.showNotification = async (_, options) => { shown = options.tag; };
      const jobs = [];
      dispatchEvent(Object.assign(new Event("push"), { data: { json: () => payload }, waitUntil: job => jobs.push(job) }));
      await Promise.all(jobs);
      return shown;
    }, pushes[0]);
    assert.equal(tag, `wicket-${matchId}-6`);

    const highlights = page.getByRole("region", { name: "Innings highlights" });
    await expect(highlights).toContainText("AI highlights", { timeout: 10000 });
    await highlights.locator("summary").click();
    await expect(highlights.getByRole("listitem")).toHaveCount(3);
    await expect(highlights).toContainText("delhi:7 took 1 wicket for 4 runs");
    await button("Ranks").click();
    await expect(page.getByRole("row").filter({ hasText: "Bonus fan" })).toContainText("10");
    await button("Ask AI").click();
    await button("Speak question").click();
    await expect(page.getByLabel("Ask the Match")).toHaveValue("What is the score in the first innings?");
    await button("Ask question").click();
    await button("Read answer aloud").click();
    assert.equal(await page.evaluate(() => window.lastSpoken), "Innings 1: 4/1.");
    await button("Turn off wicket alerts").click();
    await expect(page.getByText("Wicket alerts off.")).toBeVisible();
    assert.equal(await db.pushDevice.count({ where: { endpoint } }), 0);
    const storage = await page.evaluate(() => JSON.stringify(localStorage));
    for (const secret of [email, endpoint, "Bonus fan", "hello", "Bearer", "first innings?"]) {
      assert.ok(!storage.includes(secret));
    }
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("status")).toContainText("Offline");
    await expect(page.getByRole("article")).toContainText("4/1 · 1.0 ov");
    await deliver([2]);
    await context.setOffline(false);
    await expect(board).toContainText("2/0");
    await expect(page.getByText("Connected", { exact: true })).toBeVisible();
    // The offline snapshot must not restore credentials. Login and ask again with typed input.
    await button("Sign in").click();
    await dialog.getByLabel("Email").fill(email);
    await dialog.getByLabel("Password", { exact: true }).fill(password);
    await dialog.getByRole("button", { name: "Sign in" }).click();
    await expect(button("Your account, Bonus fan")).toBeVisible();
    await button("Ask AI").click();
    await page.getByLabel("Ask the Match").fill("What is the score?");
    await button("Ask question").click();
    await expect(page.getByText("Innings 2: 2/0.", { exact: true })).toBeVisible();
    await processWickets(send);
    await processSummary(matchId);
    assert.equal(recaps, 1);
    assert.equal(pushes.length, 1);
  });
