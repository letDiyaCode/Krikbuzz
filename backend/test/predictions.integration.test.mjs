import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { after, test } from "node:test";

if (!process.env.TEST_DATABASE_URL) throw new Error("Set TEST_DATABASE_URL to a migrated test database");
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = randomUUID();

const { app } = await import("../dist/app.js");
const { getPrisma, disconnectDatabase } = await import("../dist/database/prisma.js");
const { persistDelivery } = await import("../dist/engine/persistence.js");
const { signToken, signingKey } = await import("../dist/modules/auth/token.js");
const { settlePredictions } = await import("../dist/modules/predictions/settlement.js");
const db = getPrisma();
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const base = `http://127.0.0.1:${server.address().port}/api/matches`;
after(async () => {
  await new Promise(resolve => server.close(resolve));
  await disconnectDatabase();
});

async function fixture(t, oversLimit = 2) {
  const matchId = randomUUID();
  const users = [];
  await db.match.create({ data: {
    id: matchId, title: "Prediction test", homeTeamId: "a", awayTeamId: "b",
    status: "LIVE", oversLimit,
    innings: { create: {
      number: 1, battingTeamId: "a", bowlingTeamId: "b", status: "IN_PROGRESS",
    } },
  } });
  t.after(() => db.$transaction([
    db.prediction.deleteMany({ where: { matchId } }),
    db.commentary.deleteMany({ where: { ball: { matchId } } }),
    db.ball.deleteMany({ where: { matchId } }),
    db.innings.deleteMany({ where: { matchId } }),
    db.match.delete({ where: { id: matchId } }),
    db.user.deleteMany({ where: { id: { in: users.map(user => user.id) } } }),
  ]));

  for (const name of ["Fan", "Admin", "Other"]) {
    const user = await db.user.create({ data: {
      name, email: randomUUID() + "@example.test", passwordHash: "unused",
      role: name === "Admin" ? "ADMIN" : "FAN",
    } });
    users.push(user);
    user.token = await signToken(user, signingKey());
  }

  async function post(user, changes = {}, id = matchId) {
    const response = await fetch(`${base}/${id}/predictions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(user && { Authorization: "Bearer " + user.token }),
      },
      body: JSON.stringify({ innings: 1, over: 1, bucket: "0-5", ...changes }),
    });
    const data = await response.json();
    return [response.status, data.error?.code ?? data.prediction];
  }

  async function submit(user, changes) {
    const [status, prediction] = await post(user, changes);
    assert.equal(status, 201);
    assert.equal(prediction.status, "pending");
    return prediction.id;
  }

  async function board(id = matchId, status = 200) {
    const response = await fetch(`${base}/${id}/leaderboard`);
    assert.equal(response.status, status);
    if (status === 200) assert.equal(response.headers.get("cache-control"), "no-store");
    return (await response.json()).leaderboard;
  }

  const add = (changes = {}) => persistDelivery(matchId, players => ({ outcome: {
    ...players, batRuns: 0, noBalls: 0, byes: 0, legByes: 0, wides: 0,
    dismissal: null, dismissedPlayerId: null, ...changes,
  } }));
  async function dots(count) {
    for (let i = 0; i < count; i++) await add();
  }
  return { matchId, users, post, submit, board, add, dots };
}

test("HTTP rejects unauthorized, forged, invalid and unavailable predictions without writes", async t => {
  const { matchId, users: [fan, admin], post, board } = await fixture(t);
  assert.equal((await post(null))[0], 401);
  assert.deepEqual(await post(fan, { userId: admin.id }), [400, "INVALID_PREDICTION"]);
  assert.deepEqual(await post(fan, { bucket: "10+" }), [400, "INVALID_BUCKET"]);
  assert.deepEqual(await post(fan, { over: 2 }), [409, "TARGET_UNAVAILABLE"]);
  assert.deepEqual(await post(fan, { innings: 2 }), [409, "TARGET_UNAVAILABLE"]);
  assert.deepEqual(await post(fan, {}, randomUUID()), [404, "MATCH_NOT_FOUND"]);
  await board(randomUUID(), 404);
  await board("bad!", 400);
  assert.equal(await db.prediction.count({ where: { matchId } }), 0);
});

test("concurrent submissions create one prediction and a wide locks the over", async t => {
  const { matchId, users: [fan, admin], post, submit, add } = await fixture(t);
  const results = await Promise.all(Array.from({ length: 8 }, () => post(fan)));
  assert.equal(results.filter(([status]) => status === 201).length, 1);
  assert.equal(results.filter(([status, code]) => status === 409 && code === "DUPLICATE_PREDICTION").length, 7);
  const row = await db.prediction.findFirstOrThrow({ where: { matchId } });
  assert.equal(row.userId, fan.id);
  assert.equal(await db.prediction.count({ where: { matchId } }), 1);
  await add({ wides: 1 });
  assert.deepEqual(await post(admin), [409, "OVER_LOCKED"]);
  await submit(admin, { over: 2 });
});

test("six legal balls settle all attempts once and isolate standings by match", async t => {
  const { users: [fan, admin, other], submit, board, add, matchId } = await fixture(t);
  const second = await fixture(t);
  await submit(fan);
  await submit(admin, { bucket: "6-10" });
  await submit(other, { bucket: "11+" });
  for (const ball of [{ wides: 1 }, { batRuns: 4 }, { batRuns: 4 }, { batRuns: 1 }, {}, {}, { noBalls: 1 }]) {
    await add(ball);
  }
  assert.deepEqual(await board(), []);
  const event = await add();
  assert.deepEqual(await board(), [other, admin, fan].map(({ id, name }, i) => ({
    userId: id, name, rank: i + 1, points: [10, 3, 0][i],
  })));
  assert.deepEqual(await second.board(), []);
  const rows = () => db.prediction.findMany({ where: { matchId }, orderBy: { id: "asc" } });
  const before = await rows();
  assert.ok(before.every(row => row.status === "SETTLED" && row.settledAt));
  await db.$transaction(tx => settlePredictions(tx, event.ball, true, false));
  assert.deepEqual(await rows(), before);
});

test("failure after settlement rolls back the closing delivery and settlement together", async t => {
  const { matchId, users: [fan], submit, dots, add, board } = await fixture(t, 1);
  await submit(fan);
  await dots(5);
  const fifth = await db.ball.findFirstOrThrow({ where: { matchId, seq: 5 } });
  // Repeat the dot ball inside a transaction that fails after points are visible.
  await assert.rejects(db.$transaction(async tx => {
    const sixth = await tx.ball.create({ data: {
      ...fifth, id: randomUUID(), seq: 6, deliveryInOver: 6,
    } });
    await settlePredictions(tx, sixth, true, true);
    const scored = await tx.prediction.findFirstOrThrow({ where: { matchId } });
    assert.equal(scored.points, 10);
    throw new Error("Injected failure after scoring");
  }), /Injected failure after scoring/);
  assert.equal(await db.ball.count({ where: { matchId } }), 5);
  assert.equal(await db.prediction.count({ where: { matchId, status: "PENDING", points: null } }), 1);
  assert.deepEqual(await board(), []);
  await add();
  assert.deepEqual((await board()).map(row => row.points), [10]);
});

test("ties, innings totals, early chase and cycle reset preserve historical scores", async t => {
  const { users: [fan, admin], submit, post, add, dots, board } = await fixture(t);
  const first = await submit(fan, { cycleId: "c1" });
  await submit(admin);
  await add({ batRuns: 4 });
  await dots(11);
  assert.deepEqual((await board()).map(row => row.userId), [fan.id, admin.id].sort());
  await submit(fan, { innings: 2 });
  await dots(6);
  assert.deepEqual((await board()).map(row => row.points), [20, 10]);
  const partial = await submit(admin, { innings: 2, over: 2 });
  await add({ batRuns: 6 });
  assert.deepEqual((await board()).map(row => row.points), [20, 10]);
  const voided = await db.prediction.findUniqueOrThrow({ where: { id: partial } });
  assert.equal(voided.status, "VOID");
  assert.equal(voided.points, null);
  await add();
  assert.deepEqual(await board(), []);
  assert.deepEqual(await post(fan, { cycleId: "c1", over: 2 }), [409, "STALE_CYCLE"]);
  await submit(fan, { cycleId: "c2", over: 2 });
  await dots(11);
  assert.deepEqual((await board()).map(row => row.points), [10]);
  assert.equal((await db.prediction.findUniqueOrThrow({ where: { id: first } })).points, 10);
});

test("a chase ending on a wide voids both partial and unplayed overs", async t => {
  const { users: [fan], submit, dots, add, board } = await fixture(t);
  await dots(12);
  const partial = await submit(fan, { innings: 2 });
  await add();
  const future = await submit(fan, { innings: 2, over: 2 });
  await add({ wides: 1 });
  const rows = await db.prediction.findMany({ where: { id: { in: [partial, future] } } });
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.status === "VOID" && row.points === null && row.settledAt));
  assert.deepEqual(await board(), []);
});

test("final chase over opens only the next cycle's first over and preserves its picks through rollover", async t => {
  const { matchId, users: [fan, admin, other], post, submit, dots, add, board } = await fixture(t);
  const next = { cycleId: "c2", innings: 1, over: 1 };
  assert.deepEqual(await post(fan, next), [409, "TARGET_UNAVAILABLE"]);
  await submit(fan, { cycleId: "c1" });
  await add({ batRuns: 4 });
  await dots(17);
  assert.deepEqual(await post(fan, next), [409, "TARGET_UNAVAILABLE"]);
  await add({ wides: 1 });
  for (const invalid of [{ over: 2 }, { innings: 2 }, { cycleId: "c3" }]) {
    assert.equal((await post(fan, { ...next, ...invalid }))[0], 409);
  }
  const attempts = await Promise.all([post(fan, next), post(fan, next)]);
  assert.deepEqual(attempts.map(([status]) => status).sort(), [201, 409]);
  assert.equal(attempts.find(([status]) => status === 409)[1], "DUPLICATE_PREDICTION");
  const opening = await db.innings.findFirstOrThrow({ where: { matchId, cycle: 2 } });
  assert.equal(opening.status, "PENDING");
  const final = await add({ batRuns: 4 });
  assert.equal(final.next.match.status, "COMPLETED");
  await submit(admin, { ...next, bucket: "6-10" });
  assert.deepEqual((await board()).map(row => row.points), [10]);
  assert.deepEqual(await post(other), [409, "TARGET_UNAVAILABLE"]);
  const first = await add({ wides: 1 });
  assert.equal(first.ball.seq, final.ball.seq + 1);
  assert.equal(first.ball.inningsId, opening.id);
  assert.equal(first.next.match.currentCycle, 2);
  assert.deepEqual(await board(), []);
  assert.deepEqual(await post(other, next), [409, "OVER_LOCKED"]);
  await dots(6);
  assert.deepEqual((await board()).map(row => [row.userId, row.points]), [[fan.id, 10], [admin.id, 3]]);
});

test("early chase opens the next match and a failed opening attempt preserves the reservation", async t => {
  const { matchId, users: [fan, admin], post, submit, dots, add } = await fixture(t);
  await dots(12);
  await add({ wides: 1 });
  const next = { cycleId: "c2" };
  const id = await submit(fan, next);
  await assert.rejects(add({ wides: 1, batRuns: 1 }), /Invalid delivery/);
  const reserved = await db.innings.findFirstOrThrow({ where: { matchId, cycle: 2 } });
  assert.equal(reserved.status, "PENDING");
  assert.deepEqual(await post(fan, next), [409, "DUPLICATE_PREDICTION"]);
  const first = await add({ noBalls: 1 });
  assert.equal(first.ball.inningsId, reserved.id);
  assert.deepEqual(await post(admin, next), [409, "OVER_LOCKED"]);
  await dots(6);
  assert.equal((await db.prediction.findUniqueOrThrow({ where: { id } })).points, 10);
});
