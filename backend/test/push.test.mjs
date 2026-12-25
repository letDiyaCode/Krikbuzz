import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { after, test } from "node:test";
import { generateVAPIDKeys, generateRequestDetails } from "web-push";

if (!process.env.TEST_DATABASE_URL) throw new Error("Set TEST_DATABASE_URL to a migrated test database");
const keys = generateVAPIDKeys();
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: process.env.TEST_DATABASE_URL, JWT_SECRET: randomUUID(),
  VAPID_SUBJECT: "mailto:test@example.org", VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey,
});
const { app } = await import("../dist/app.js");
const { signToken, signingKey } = await import("../dist/modules/auth/token.js");
const { getPrisma, disconnectDatabase } = await import("../dist/database/prisma.js");
const { persistDelivery } = await import("../dist/engine/persistence.js");
const { processWickets } = await import("../dist/modules/notifications/worker.js");
const db = getPrisma();
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
after(async () => {
  await new Promise(resolve => server.close(resolve));
  await disconnectDatabase();
});

async function setup(t) {
  const [id, other, fan, stranger] = Array.from({ length: 4 }, () => randomUUID());
  const matchId = { in: [id, other] };
  t.after(async () => {
    await db.user.deleteMany({ where: { id: { in: [fan, stranger] } } });
    await db.commentary.deleteMany({ where: { ball: { matchId } } });
    await db.ball.deleteMany({ where: { matchId } });
    await db.innings.deleteMany({ where: { matchId } });
    await db.match.deleteMany({ where: { id: matchId } });
  });
  for (const key of [id, other]) await db.match.create({ data: {
    id: key, title: "Mumbai vs Delhi", homeTeamId: "mumbai", awayTeamId: "delhi", status: "LIVE",
    oversLimit: 2, innings: { create: {
      number: 1, battingTeamId: "mumbai", bowlingTeamId: "delhi", status: "IN_PROGRESS",
    } },
  } });
  const tokens = await Promise.all([fan, stranger].map(async key => {
    const user = await db.user.create({ data: { id: key, email: key + "@example.org", name: "Fan", passwordHash: "unused" } });
    return signToken(user, signingKey());
  }));
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/" + randomUUID(), expirationTime: null,
    keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString("base64url") },
  };
  async function api(action, status = 200, actor = 0, match = id, sub = subscription) {
    const get = action === "key";
    const result = await fetch(`http://127.0.0.1:${server.address().port}/api/matches/${match}/wicket-alerts${get ? "/key" : ""}`, {
      method: get ? "GET" : "POST", headers: {
        "Content-Type": "application/json", ...(tokens[actor] && { Authorization: "Bearer " + tokens[actor] }),
      }, body: get ? undefined : JSON.stringify({ action, subscription: sub }),
    });
    const data = await result.json();
    assert.equal(result.status, status, JSON.stringify(data));
    return data;
  }
  const ball = (wicket = true, match = id) => persistDelivery(match, players => ({ outcome: {
    ...players, batRuns: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0,
    dismissal: wicket ? "BOWLED" : null, dismissedPlayerId: wicket ? players.strikerId : null,
  } }));
  return { id, other, api, ball, subscription };
}

test("authenticated subscriptions validate provider, keys, expiry and ownership", async t => {
  const { id, api, subscription, other } = await setup(t);
  assert.deepEqual(await api("key"), { publicKey: keys.publicKey });
  await api("enable", 401, -1);
  for (const invalid of [
    { endpoint: "https://127.0.0.1/push" }, { endpoint: "https://fcm.googleapis.com.evil.test/send" },
    { expirationTime: 1 }, { keys: { ...subscription.keys, p256dh: "a".repeat(87) } },
  ]) await api("enable", 400, 0, id, { ...subscription, ...invalid });
  await Promise.all([api("enable"), api("enable")]);
  assert.deepEqual(await api("status", 200, 1), { enabled: false });
  await api("enable", 409, 1);
  await api("disable", 200, 1);
  assert.deepEqual(await api("status"), { enabled: true });
  await api("enable", 200, 0, other);
  assert.deepEqual(await api("disable"), { enabled: false, unsubscribe: false });
  assert.deepEqual(await api("disable", 200, 0, other), { enabled: false, unsubscribe: true });
  assert.equal(await db.pushDevice.count({ where: { endpoint: subscription.endpoint } }), 0);
});

test("only new committed wickets send once across workers, while play continues", async t => {
  const { api, ball, id, other } = await setup(t);
  await ball();
  await api("enable");
  await ball(false);
  await ball(true, other);
  const sent = [];
  const release = Promise.withResolvers(), started = Promise.withResolvers();
  async function send(sub, payload, options) {
    sent.push(JSON.parse(payload));
    const request = generateRequestDetails(sub, payload, options);
    assert.ok(request.body.length);
    started.resolve();
    await release.promise;
  }
  await processWickets(async (_, data) => sent.push(JSON.parse(data)));
  assert.equal(sent.length, 0);
  await ball();
  await api("enable");
  const work = Promise.all([processWickets(send), processWickets(send)]);
  await Promise.race([started.promise, work.then(() => assert.fail("No send claimed"))]);
  await ball(false);
  release.resolve();
  await work;
  await processWickets(async (_, data) => sent.push(JSON.parse(data)));
  assert.equal(sent.length, 1);
  assert.deepEqual(Object.keys(sent[0]).sort(), ["body", "matchId", "seq", "title"]);
  assert.equal(sent[0].matchId, id);
  assert.equal(sent[0].seq, 3);
  assert.match(sent[0].body, /bowled/);
  await api("disable");
  await ball();
  await processWickets(async (_, data) => sent.push(JSON.parse(data)));
  assert.equal(sent.length, 1);
});

test("temporary failures keep the subscription, expired push endpoints are removed", async t => {
  const { api, ball } = await setup(t);
  for (const statusCode of [503, 404, 410]) {
    await api("enable");
    await ball();
    await processWickets(async () => { throw { statusCode }; });
    assert.equal((await api("status")).enabled, statusCode === 503);
  }
});
