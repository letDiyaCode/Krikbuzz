import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { RedisBus } from "../dist/realtime/redisBus.js";

const createdAt = new Date();
const ball = {
  type: "ball", matchId: "demo", seq: 7, cycleId: "c1", innings: 1, over: 2,
  delivery: {
    id: "b", matchId: "demo", seq: 7, over: 2, deliveryInOver: 1, inningsId: "i",
    strikerId: "a", nonStrikerId: "b", bowlerId: "c", batRuns: 0, totalRuns: 0,
    wides: 0, noBalls: 0, byes: 0, legByes: 0, bowlerRuns: 0, legal: true,
    dismissal: null, dismissedPlayerId: null, crossedOnRunOut: false, createdAt,
  },
  scoreAfter: { runs: 0, legalBalls: 7, wickets: 0, runRate: 0 }, createdAt, commentary: null,
};

function setup(t) {
  const clients = [], events = [];
  const recover = t.mock.fn();
  const bus = new RedisBus("redis://localhost", event => events.push(event), recover, url => {
    assert.equal(url, "redis://localhost");
    const client = Object.assign(new EventEmitter(), {
      status: "connecting", disconnect: t.mock.fn(), publish: t.mock.fn(async () => 1),
      subscribe: t.mock.fn(async () => 1), unsubscribe: t.mock.fn(async () => 0),
      ready() { this.status = "ready"; this.emit("ready"); },
    });
    clients.push(client);
    return client;
  });
  assert.equal(clients.length, 2);
  t.after(() => bus.stop());
  const [pub, sub] = clients;
  return { bus, pub, sub, recover, events };
}

test("separate connections, match routing, own echo suppression and wire round trip", t => {
  const { bus, pub, sub, events } = setup(t);
  pub.ready();
  sub.ready();
  bus.publish(ball); // No local viewers needed to publish.
  const [channel, payload] = pub.publish.mock.calls[0].arguments;
  assert.equal(channel, "krikbuzz:v1:match:demo");
  const incoming = JSON.stringify({ ...JSON.parse(payload), origin: randomUUID() });
  sub.emit("message", channel, incoming);
  bus.watch("demo", true);
  bus.watch("demo", true);
  assert.equal(sub.subscribe.mock.callCount(), 1);
  assert.deepEqual(sub.subscribe.mock.calls[0].arguments, [channel]);
  sub.emit("message", channel, payload);
  assert.deepEqual(events, []);
  sub.emit("message", channel, incoming);
  assert.deepEqual(events, [ball]);
  bus.watch("demo", false);
  assert.deepEqual(sub.unsubscribe.mock.calls[0].arguments, [channel]);
  sub.emit("message", channel, incoming);
  assert.equal(events.length, 1);
});

test("invalid JSON, mismatched channels and inconsistent sequences are rejected", t => {
  const { bus, sub, events } = setup(t);
  const errors = t.mock.method(console, "error", () => {});
  bus.watch("demo", true);
  sub.ready();
  const send = event => sub.emit("message", "krikbuzz:v1:match:demo", JSON.stringify({ origin: randomUUID(), event }));
  sub.emit("message", "krikbuzz:v1:match:demo", "{");
  send({ ...ball, matchId: "other" });
  send({ ...ball, seq: 8 });
  send({ ...ball, delivery: null });
  assert.deepEqual(events, []);
  assert.equal(errors.mock.callCount(), 4);
});

test("outage, failed publish, subscription restoration and idempotent shutdown", async t => {
  const { bus, pub, sub, recover } = setup(t);
  const errors = t.mock.method(console, "error", () => {});
  const warnings = t.mock.method(console, "warn", () => {});
  bus.watch("old", true);
  sub.ready();
  sub.status = "reconnecting";
  sub.emit("error", new Error("offline"));
  sub.emit("reconnecting");
  bus.publish(ball);
  assert.equal(pub.publish.mock.callCount(), 0);
  assert.equal(warnings.mock.callCount(), 2);
  bus.watch("old", false);
  bus.watch("demo", true);
  sub.ready();
  assert.equal(recover.mock.callCount(), 2);
  assert.deepEqual(sub.subscribe.mock.calls.map(c => c.arguments[0]), [
    "krikbuzz:v1:match:old", "krikbuzz:v1:match:demo",
  ]);
  pub.ready();
  pub.publish.mock.mockImplementationOnce(async () => { throw new Error("dropped"); });
  bus.publish(ball);
  await Promise.resolve();
  assert.equal(errors.mock.callCount(), 2);
  bus.stop();
  bus.stop();
  bus.publish(ball);
  assert.equal(pub.publish.mock.callCount(), 1);
  for (const client of [pub, sub]) assert.equal(client.disconnect.mock.callCount(), 1);
});
