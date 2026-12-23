import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { Simulator } from "../dist/engine/simulator.js";

test("start is idempotent, stop cancels future ticks and restart works", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  const loop = new Simulator(async () => { calls++; });
  loop.start();
  loop.start();
  await setImmediate();
  assert.equal(calls, 1);
  t.mock.timers.tick(2000);
  await setImmediate();
  assert.equal(calls, 2);
  await loop.stop();
  t.mock.timers.tick(6000);
  await setImmediate();
  assert.equal(calls, 2);
  loop.start();
  await loop.stop();
  assert.equal(calls, 3);
});

test("a slow delivery never overlaps and shutdown waits for it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gate = Promise.withResolvers();
  let calls = 0;
  const loop = new Simulator(async () => { calls++; await gate.promise; });
  loop.start();
  await setImmediate();
  t.mock.timers.tick(10000);
  let stopped = false;
  const done = loop.stop().then(() => { stopped = true; });
  await setImmediate();
  assert.equal(stopped, false);
  gate.resolve();
  await done;
  t.mock.timers.tick(4000);
  await setImmediate();
  assert.equal(calls, 1);
});

test("a failed attempt is logged and retried", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const log = t.mock.method(console, "error", () => {});
  let calls = 0;
  const loop = new Simulator(async () => {
    if (++calls === 1) throw new Error("connection failure");
  });
  loop.start();
  await setImmediate();
  assert.equal(log.mock.callCount(), 1);
  t.mock.timers.tick(2000);
  await loop.stop();
  assert.equal(calls, 2);
});
