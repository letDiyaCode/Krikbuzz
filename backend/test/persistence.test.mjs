import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, after } from "node:test";

if (!process.env.TEST_DATABASE_URL) throw new Error("Set TEST_DATABASE_URL to a migrated test database");
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.NODE_ENV = "test";
const { getPrisma, disconnectDatabase } = await import("../dist/database/prisma.js");
const { loadMatchState, persistDelivery } = await import("../dist/engine/persistence.js");
after(disconnectDatabase);

async function fixture(t) {
  const id = randomUUID();
  await getPrisma().match.create({ data: {
    id, title: "Integration test", homeTeamId: "a", awayTeamId: "b",
    status: "LIVE", oversLimit: 1,
    innings: { create: {
      number: 1, battingTeamId: "a", bowlingTeamId: "b", status: "IN_PROGRESS",
    } },
  } });
  t.after(async () => {
    const db = getPrisma();
    await db.ball.deleteMany({ where: { matchId: id } });
    await db.innings.deleteMany({ where: { matchId: id } });
    await db.match.delete({ where: { id } });
  });
  return id;
}

const delivery = (changes = {}) => players => ({ outcome: {
  ...players, batRuns: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0,
  dismissal: null, dismissedPlayerId: null, ...changes,
} });

test("concurrent writes serialize across innings, completion and a new cycle", async t => {
  const id = await fixture(t);
  const events = await Promise.all(Array.from({ length: 13 }, () => persistDelivery(id, delivery())));
  events.sort((a, b) => a.ball.seq - b.ball.seq);
  assert.deepEqual(events.map(e => e.ball.seq), Array.from({ length: 13 }, (_, i) => i + 1));
  assert.equal(events[5].next.target, 1);
  assert.equal(events[11].next.match.status, "COMPLETED");
  assert.equal(events[12].next.match.currentCycle, 2);
  assert.equal(events[12].ball.deliveryInOver, 1);
  assert.deepEqual(await loadMatchState(id), events[12].next);
  const rows = await getPrisma().innings.findMany({
    where: { matchId: id }, orderBy: [{ cycle: "asc" }, { number: "asc" }],
  });
  assert.deepEqual(rows.map(r => r.legalBalls), [6, 6, 1]);
});

test("reconnect restores crossed run-out, strike and illegal attempts", async t => {
  const id = await fixture(t);
  await persistDelivery(id, delivery({ wides: 2 }));
  const event = await persistDelivery(id, players => ({
    ...delivery({ dismissal: "RUN_OUT", dismissedPlayerId: players.nonStrikerId })(players),
    crossedOnRunOut: true,
  }));
  assert.equal(event.ball.crossedOnRunOut, true);
  await disconnectDatabase();
  assert.deepEqual(await loadMatchState(id), event.next);
  const next = await persistDelivery(id);
  assert.equal(next.ball.seq, 3);
  assert.equal(next.ball.deliveryInOver, 3);
  assert.equal(next.ball.strikerId, event.next.players.strikerId);
  assert.deepEqual(await loadMatchState(id), next.next);
});

test("failed first ball of a new cycle rolls back its innings and preserves cursor", async t => {
  const id = await fixture(t);
  for (let i = 0; i < 6; i++) await persistDelivery(id, delivery());
  const win = await persistDelivery(id, delivery({ noBalls: 1, batRuns: 4 }));
  assert.equal(win.ball.totalRuns, 1);
  assert.equal(win.ball.batRuns, 0);
  await assert.rejects(persistDelivery(id, delivery({ wides: 1, batRuns: 1 })), /Invalid delivery/);
  assert.equal(await getPrisma().innings.count({ where: { matchId: id } }), 2);
  assert.deepEqual(await loadMatchState(id), win.next);
  assert.equal((await persistDelivery(id, delivery())).ball.seq, 8);
});

test("refuses inconsistent snapshots without appending another ball", async t => {
  const id = await fixture(t);
  await persistDelivery(id, delivery());
  await getPrisma().innings.updateMany({ where: { matchId: id }, data: { runs: 99 } });
  await assert.rejects(persistDelivery(id), /snapshot disagrees/);
  assert.equal(await getPrisma().ball.count({ where: { matchId: id } }), 1);
});
