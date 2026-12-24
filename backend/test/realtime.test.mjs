import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, test } from "node:test";
import WebSocket from "ws";

if (!process.env.TEST_DATABASE_URL) throw new Error("Set TEST_DATABASE_URL to a migrated test database");
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = randomUUID();

const { app } = await import("../dist/app.js");
const { signToken, signingKey } = await import("../dist/modules/auth/token.js");
const { attachWebSocketServer } = await import("../dist/websocket.js");
const { getPrisma, disconnectDatabase } = await import("../dist/database/prisma.js");
const { persistDelivery } = await import("../dist/engine/persistence.js");
const { onBallCommitted, publishBall } = await import("../dist/engine/ballEvents.js");
after(disconnectDatabase);

const timeout = 30000;
const dot = players => ({ outcome: {
  ...players, batRuns: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0,
  dismissal: null, dismissedPlayerId: null,
} });

async function setup(t) {
  const db = getPrisma();
  const ids = [randomUUID(), randomUUID()];
  const clients = new Set();
  const committed = new Map();
  // Register before the broadcaster so the clock includes fan-out to all clients.
  const unsubscribe = onBallCommitted(event => {
    if (ids.includes(event.matchId)) committed.set(event.delivery.id, performance.now());
  });
  const server = createServer(app);
  const hub = attachWebSocketServer(server);
  assert.equal(attachWebSocketServer(server), hub);
  t.after(async () => {
    unsubscribe();
    for (const ws of clients) ws.terminate();
    const closed = once(hub, "close");
    hub.shutdown();
    await closed;
    await new Promise(resolve => server.close(resolve));
    assert.equal(hub.clients.size, 0);
    const matchId = { in: ids };
    await db.chatMessage.deleteMany({ where: { matchId } });
    await db.commentary.deleteMany({ where: { ball: { matchId } } });
    await db.ball.deleteMany({ where: { matchId } });
    await db.innings.deleteMany({ where: { matchId } });
    await db.match.deleteMany({ where: { id: matchId } });
  });

  for (const id of ids) {
    await db.match.create({ data: {
      id, title: "Realtime test", homeTeamId: "a", awayTeamId: "b",
      oversLimit: 1, status: "LIVE",
      innings: { create: {
        number: 1, battingTeamId: "a", bowlingTeamId: "b", status: "IN_PROGRESS",
      } },
    } });
  }
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `ws://127.0.0.1:${server.address().port}/ws`;

  async function connect(id, since = 0) {
    const ws = new WebSocket(`${url}?matchId=${id}&since=${since}`);
    clients.add(ws);
    const events = [];
    const arrivals = [];
    ws.on("message", data => {
      const now = performance.now();
      const event = JSON.parse(data);
      events.push(event);
      arrivals.push(now);
    });
    await once(ws, "open");
    return { ws, events, arrivals };
  }
  return { ids, hub, connect, committed, port: server.address().port };
}

async function received(client, count) {
  while (client.events.length < count) await once(client.ws, "message");
}

async function verify(clients, id, since, end) {
  const rows = await getPrisma().ball.findMany({
    where: { matchId: id, seq: { gt: since, lte: end } }, orderBy: { seq: "asc" },
  });
  assert.equal(rows.length, end - since);
  for (const client of clients) {
    await received(client, rows.length);
    assert.equal(client.events.length, rows.length);
    for (const [i, event] of client.events.entries()) {
      assert.equal(event.type, "ball");
      assert.equal(event.matchId, id);
      assert.equal(event.seq, since + i + 1);
      assert.equal(event.delivery.id, rows[i].id);
      assert.equal(event.delivery.totalRuns, rows[i].totalRuns);
    }
  }
}

test("50 simultaneous clients receive every live delivery within one second", { timeout }, async t => {
  const { connect, ids: [id], hub, committed } = await setup(t);
  const clients = await Promise.all(Array.from({ length: 50 }, () => connect(id)));
  assert.equal(hub.clients.size, 50);
  const starts = new Map();
  for (let i = 0; i < 20; i++) {
    const start = performance.now();
    const { ball } = await persistDelivery(id, dot);
    starts.set(ball.id, start);
  }
  await verify(clients, id, 0, 20);
  for (const [label, timestamps] of [["Publication", committed], ["Before persistence", starts]]) {
    const times = clients.flatMap(client => client.events.map((event, i) =>
      client.arrivals[i] - timestamps.get(event.delivery.id)
    )).sort((a, b) => a - b);
    assert.equal(times.length, 1000);
    const late = times.filter(ms => ms > 1000).length;
    t.diagnostic(`${label} to receipt: n=${times.length}, p50=${times[499].toFixed(2)} ms, ` +
      `p95=${times[949].toFixed(2)} ms, max=${times.at(-1).toFixed(2)} ms, late=${late}`);
    assert.ok(times.every(ms => ms >= 0 && ms <= 1000));
  }
});

test("concurrent reconnects replay only missed events and stay isolated across matches", { timeout }, async t => {
  const { connect, ids: [id, other] } = await setup(t);
  const peer = await connect(other);
  const clients = await Promise.all(Array.from({ length: 10 }, () => connect(id)));
  for (let i = 0; i < 3; i++) await persistDelivery(id, dot);
  await verify(clients, id, 0, 3);
  await Promise.all(clients.map(async ({ ws }) => {
    const closed = once(ws, "close");
    ws.close(1000);
    await closed;
  }));
  await persistDelivery(other, dot);
  for (let i = 0; i < 11; i++) await persistDelivery(id, dot);
  const resumed = await Promise.all(clients.map(c => connect(id, c.events.at(-1).seq)));
  await Promise.all(resumed.map(c => received(c, 11)));
  await persistDelivery(id, dot);
  await persistDelivery(other, dot);
  await verify(resumed, id, 3, 15);
  await verify([peer], other, 0, 2);
  assert.equal(resumed[0].events[3].innings, 2);
  assert.equal(resumed[0].events[9].cycleId, "c2");
});

test("commits during blocked replay and duplicate notifications are delivered exactly once", { timeout }, async t => {
  const { connect, ids: [id], hub } = await setup(t);
  const original = await connect(id);
  for (let i = 0; i < 105; i++) await persistDelivery(id, dot);
  await received(original, 105);
  const paused = Promise.withResolvers();
  hub.prependOnceListener("connection", socket => {
    const send = socket.send.bind(socket);
    socket.send = (data, done) => {
      if (JSON.parse(data).seq === 2) paused.resolve(() => send(data, done));
      else send(data, done);
    };
  });
  const replay = await connect(id, 1);
  const resume = await paused.promise;
  for (let i = 0; i < 5; i++) await persistDelivery(id, dot);
  await received(original, 110);
  publishBall(original.events[109]);
  assert.equal(replay.events.length, 0);
  resume();
  await received(replay, 109);
  await persistDelivery(id, dot);
  await verify([original], id, 0, 111);
  await verify([replay], id, 1, 111);
  assert.deepEqual(replay.events, original.events.slice(1));
});

test("a slow peer and a disconnect during broadcast do not block healthy clients", { timeout }, async t => {
  const { connect, ids: [id], hub } = await setup(t);
  const slow = await connect(id);
  const dropping = await connect(id);
  const healthy = await connect(id);
  await persistDelivery(id, dot);
  await Promise.all([slow, dropping, healthy].map(c => received(c, 1)));
  const [blocked, interrupted] = hub.clients;
  // Force backpressure deterministically, independent of OS socket buffer sizes.
  Object.defineProperty(blocked, "bufferedAmount", { get: () => 1024 * 1024 + 1 });
  interrupted.send = (_data, done) => {
    interrupted.terminate();
    done(new Error("Disconnected during send"));
  };
  const closed = Promise.all([slow.ws, dropping.ws, blocked, interrupted].map(ws => once(ws, "close")));
  await persistDelivery(id, dot);
  const [[code]] = await closed;
  assert.equal(code, 1013);
  assert.equal(hub.clients.size, 1);
  await persistDelivery(id, dot);
  await verify([healthy], id, 0, 3);
  const recovered = await connect(id, 1);
  await verify([recovered], id, 1, 3);
});

test("only committed chat reaches match subscribers and ball replay keeps its cursor", { timeout }, async t => {
  const { ids: [id, other], connect, port } = await setup(t);
  const db = getPrisma();
  const user = await db.user.create({ data: {
    name: "Fan", email: randomUUID() + "@example.test", passwordHash: "unused",
  } });
  t.after(() => db.user.delete({ where: { id: user.id } }));
  const token = await signToken(user, signingKey());
  const url = `http://127.0.0.1:${port}/api/matches/${id}/chat`;
  const post = message => fetch(url, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  const [first, second, isolated] = await Promise.all([connect(id), connect(id), connect(other)]);
  await persistDelivery(id, dot);
  assert.equal((await post("You idiot")).status, 422);
  const response = await post("  Great shot!  ");
  assert.equal(response.status, 201);
  const event = await response.json();
  assert.equal(event.type, "chat");
  assert.equal(event.message, "Great shot!");
  assert.equal("seq" in event, false);
  assert.deepEqual(await (await fetch(url)).json(), { messages: [event] });

  // Subsequent balls mark the end of the observation window on both matches.
  await persistDelivery(id, dot);
  await persistDelivery(other, dot);
  await Promise.all([received(first, 3), received(second, 3), received(isolated, 1)]);
  for (const client of [first, second]) {
    assert.deepEqual(client.events.map(e => e.seq), [1, undefined, 2]);
    assert.deepEqual(client.events[1], event);
  }
  assert.deepEqual(isolated.events.map(e => e.matchId), [other]);

  const resumed = await connect(id, 1);
  await persistDelivery(id, dot);
  await received(resumed, 2);
  assert.deepEqual(resumed.events.map(e => e.seq), [2, 3]);
});
