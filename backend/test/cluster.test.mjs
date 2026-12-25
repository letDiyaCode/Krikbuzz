import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { test } from "node:test";
import WebSocket from "ws";

if (!process.env.TEST_DATABASE_URL) throw new Error("Set TEST_DATABASE_URL to a migrated test database");

// Only interrupt our own ephemeral broker. Never stop or flush a configured Redis service.
async function broker(port) {
  const child = spawn(process.env.REDIS_SERVER || "redis-server", [
    "--bind", "127.0.0.1", "--port", String(port), "--save", "", "--appendonly", "no",
  ], { stdio: ["ignore", "pipe", "inherit"] });
  await once(child, "spawn");
  const lines = createInterface({ input: child.stdout });
  for await (const line of lines) {
    if (line.includes("Ready to accept connections")) {
      child.stdout.resume();
      return async () => {
        const exited = once(child, "exit");
        child.kill("SIGTERM");
        await exited;
      };
    }
  }
  throw new Error("Test Redis exited before accepting connections");
}

test("two backend processes with shared PostgreSQL and Redis", { timeout: 60000 }, async t => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  Object.assign(process.env, {
    DATABASE_URL: process.env.TEST_DATABASE_URL, NODE_ENV: "test", JWT_SECRET: randomUUID(),
    REDIS_URL: `redis://127.0.0.1:${port}`,
  });
  let stopRedis = await broker(port);
  t.after(async () => stopRedis?.());

  const { app } = await import("../dist/app.js");
  const { attachWebSocketServer } = await import("../dist/websocket.js");
  const { getPrisma, disconnectDatabase } = await import("../dist/database/prisma.js");
  const { persistDelivery } = await import("../dist/engine/persistence.js");
  const db = getPrisma();
  const id = randomUUID(), other = randomUUID();
  const ids = { in: [id, other] };
  const sockets = new Set();
  const server = createServer(app);
  const hub = attachWebSocketServer(server);
  const { publisher, subscriber } = hub.bus;
  const remote = fork(new URL("./fixtures/realtime-instance.mjs", import.meta.url));
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    const closed = once(hub, "close");
    hub.shutdown();
    server.close();
    if (remote.connected) {
      const exited = once(remote, "exit");
      remote.disconnect();
      await exited;
    }
    await closed;
    try {
      await db.commentary.deleteMany({ where: { ball: { matchId: ids } } });
      await db.ball.deleteMany({ where: { matchId: ids } });
      await db.innings.deleteMany({ where: { matchId: ids } });
      await db.match.deleteMany({ where: { id: ids } });
    } finally {
      await disconnectDatabase();
    }
  });
  server.listen(0, "127.0.0.1");
  const [[{ port: a }]] = await Promise.all([once(remote, "message"), once(server, "listening"),
    once(publisher, "ready"), once(subscriber, "ready")]);
  const b = server.address().port;
  for (const matchId of ids.in) {
    await db.match.create({ data: {
      id: matchId, title: "Cluster test", homeTeamId: "a", awayTeamId: "b",
      oversLimit: 1, status: "LIVE",
      innings: { create: { number: 1, battingTeamId: "a", bowlingTeamId: "b", status: "IN_PROGRESS" } },
    } });
  }

  async function writeA(count, matchId = id) {
    const reply = once(remote, "message");
    remote.send({ count, matchId });
    assert.deepEqual((await reply)[0], { ok: true });
  }
  async function connect(instance, matchId = id, since = 0) {
    const ws = new WebSocket(`ws://127.0.0.1:${instance}/ws?matchId=${matchId}&since=${since}`);
    sockets.add(ws);
    const events = [];
    ws.on("message", data => events.push(JSON.parse(data)));
    await once(ws, "open");
    return { ws, events, matchId, since };
  }
  async function verify(...clients) {
    for (const { ws, events, matchId, since } of clients) {
      const rows = await db.ball.findMany({
        where: { matchId, seq: { gt: since } }, orderBy: { seq: "asc" },
      });
      assert.ok(rows.length);
      while (events.length < rows.length) {
        await once(ws, "message", { signal: AbortSignal.timeout(8000) });
      }
      assert.deepEqual(events.map(e => [e.type, e.matchId, e.seq, e.delivery.id, e.delivery.totalRuns]),
        rows.map((row, i) => ["ball", matchId, since + i + 1, row.id, row.totalRuns]));
      assert.deepEqual(rows.map(row => row.seq), events.map(e => e.seq));
    }
  }

  const local = await connect(a);
  const peer = await connect(b);
  const isolated = await connect(b, other);
  const forwarded = t.mock.method(hub, "broadcast");
  const channel = `krikbuzz:v1:match:${id}`;
  async function subscribed() {
    const signal = AbortSignal.timeout(8000);
    while (Number((await publisher.pubsub("NUMSUB", channel))[1]) !== 2) signal.throwIfAborted();
  }

  await t.test("remote publication, match isolation, duplicate suppression and concurrent writers", async () => {
    await subscribed();
    const incoming = once(subscriber, "message");
    await writeA(1);
    const [name, data] = await incoming;
    assert.equal(name, channel);
    assert.deepEqual(forwarded.mock.calls[0].arguments[0].delivery.id, JSON.parse(data).event.delivery.id);
    await publisher.publish(channel, data);
    await Promise.all([writeA(6), ...Array.from({ length: 4 }, () => persistDelivery(id))]);
    await writeA(1, other);
    await verify(local, peer, isolated);
    assert.deepEqual(local.events, peer.events);
    assert.equal(peer.events.length, 11);
    assert.equal(isolated.events.length, 1);
  });

  await t.test("client reconnect buffers remote commits while replay is blocked", async () => {
    const since = peer.events.at(-1).seq;
    const closed = once(peer.ws, "close");
    peer.ws.close();
    await closed;
    await writeA(4);
    const paused = Promise.withResolvers();
    hub.prependOnceListener("connection", socket => {
      const send = socket.send.bind(socket);
      socket.send = (data, done) => {
        socket.send = send;
        paused.resolve(() => send(data, done));
      };
    });
    const resumed = await connect(b, id, since);
    const release = await paused.promise;
    await subscribed();
    const buffered = Promise.withResolvers();
    const onMessage = (name, data) => {
      if (name === channel && JSON.parse(data).event.seq === since + 7) buffered.resolve();
    };
    subscriber.on("message", onMessage);
    await writeA(3);
    await buffered.promise;
    subscriber.off("message", onMessage);
    await verify(local);
    assert.equal(resumed.events.length, 0);
    release();
    await verify(resumed);
    assert.deepEqual(resumed.events, local.events.slice(since));
  });

  await t.test("slow socket closes independently and replays from its cursor", async () => {
    const since = local.events.at(-1).seq;
    hub.prependOnceListener("connection", socket => {
      Object.defineProperty(socket, "bufferedAmount", { get: () => 1024 * 1024 + 1 });
    });
    const slow = await connect(b, id, since);
    const closed = once(slow.ws, "close");
    await writeA(1);
    assert.equal((await closed)[0], 1013);
    const recovered = await connect(b, id, since);
    await writeA(1);
    await verify(local, recovered);
  });

  await t.test("database repairs a missed tail during outage, then live Redis forwarding resumes", async () => {
    const healthy = await connect(b, id, local.events.at(-1).seq);
    // Establish live delivery first, so initial replay cannot mask a missed tail.
    await writeA(1);
    await verify(healthy);
    const offline = once(subscriber, "close");
    await stopRedis();
    stopRedis = undefined;
    await offline;
    await writeA(2);
    await verify(local, healthy);
    assert.equal(healthy.events.length, 3);
    const ready = Promise.all([subscriber, publisher].map(client =>
      new Promise(resolve => client.once("ready", resolve))));
    stopRedis = await broker(port);
    await ready;
    await writeA(0);
    await subscribed();
    const incoming = once(subscriber, "message");
    await writeA(1);
    const [name, data] = await incoming;
    assert.equal(name, channel);
    assert.equal(forwarded.mock.calls.at(-1).arguments[0].delivery.id, JSON.parse(data).event.delivery.id);
    await verify(local, healthy, isolated);
    assert.deepEqual(healthy.events, local.events.slice(healthy.since));
  });
});
