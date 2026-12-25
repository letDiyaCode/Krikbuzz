import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { test, after } from "node:test";

if (!process.env.TEST_DATABASE_URL) throw new Error("Set TEST_DATABASE_URL to a migrated test database");
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = randomUUID();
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
    await db.commentary.deleteMany({ where: { ball: { matchId: id } } });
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

test("simulation endpoint authorizes one committed delivery using the current role", async t => {
  const { app } = await import("../dist/app.js");
  const { signToken, signingKey } = await import("../dist/modules/auth/token.js");
  const id = await fixture(t);
  const db = getPrisma();
  const user = await db.user.create({ data: {
    name: "Test", email: id + "@example.test", passwordHash: "invalid-test-hash",
  } });
  t.after(async () => { await db.user.delete({ where: { id: user.id } }); });
  const token = await signToken(user, signingKey());
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => server.once("listening", resolve).once("error", reject));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const post = (matchId, auth, body) => fetch(
    `http://127.0.0.1:${server.address().port}/api/matches/${matchId}/simulate`, {
      method: "POST", body,
      headers: { "Content-Type": "application/json", ...(auth && { Authorization: "Bearer " + token }) },
    });
  assert.equal((await post(id, false)).status, 401);
  assert.equal((await post(id, true)).status, 403);
  await db.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
  assert.equal((await post(randomUUID(), true)).status, 404);
  assert.equal((await post(id, true, '{"runs":6}')).status, 400);
  const response = await post(id, true, "{}");
  assert.equal(response.status, 200);
  const event = await response.json();
  assert.equal(event.type, "ball");
  assert.equal(event.seq, 1);
  const saved = await db.ball.findMany({ where: { matchId: id } });
  assert.equal(saved.length, 1);
  assert.equal(event.scoreAfter.runs, saved[0].totalRuns);
  assert.equal(event.seq, saved[0].seq);
});

test("history resumes mid-innings and reproduces committed events across cycles", async t => {
  const { readBallHistory } = await import("../dist/engine/history.js");
  const { toBallEvent } = await import("../dist/engine/ballEvents.js");
  const id = await fixture(t);
  const events = [];
  for (const changes of [
    { wides: 2 }, { noBalls: 1, byes: 1 }, { dismissal: "CAUGHT", dismissedPlayerId: "a:1" },
    ...Array.from({ length: 12 }, () => ({})),
  ]) {
    events.push(toBallEvent(await persistDelivery(id, delivery(changes))));
  }
  await disconnectDatabase();
  for (const since of [0, 2, 7, 14, 15]) {
    const replay = await Array.fromAsync(readBallHistory(id, since, 15));
    assert.deepEqual(replay, events.slice(since));
  }
  assert.deepEqual(await Array.fromAsync(readBallHistory(id, 2, 5)), events.slice(2, 5));
});

test("replay and live writes share one ordered cursor across both handoff windows",
  { timeout: 10000 }, async t => {
    const { BallStream } = await import("../dist/realtime/ballStream.js");
    const { toBallEvent } = await import("../dist/engine/ballEvents.js");
    const id = await fixture(t);
    const commit = async () => toBallEvent(await persistDelivery(id, delivery()));
    await commit();
    const second = await commit();
    const third = await commit();
    const replay = Promise.withResolvers();
    const flushing = Promise.withResolvers();
    const live = Promise.withResolvers();
    const sent = [];
    const socket = {
      readyState: 1,
      bufferedAmount: 0,
      send(data, done) {
        const { seq } = JSON.parse(data);
        sent.push(seq);
        if (seq === 2) replay.resolve(done);
        else if (seq === 4) flushing.resolve(done);
        else {
          done();
          if (seq === 8) live.resolve();
        }
      },
      close() { assert.fail("unexpected stream failure"); },
    };
    const stream = new BallStream(socket, id, 1);
    t.after(() => stream.stop());
    // Simulate notification arriving after registration but before the snapshot.
    stream.enqueue(third);
    const ready = stream.start();
    const resumeReplay = await replay.promise;
    stream.enqueue(second);
    const fourth = await commit();
    stream.enqueue(fourth);
    stream.enqueue(fourth);
    assert.deepEqual(sent, [2]);
    resumeReplay();

    const resumeFlush = await flushing.promise;
    const fifth = await commit();
    const sixth = await commit();
    stream.enqueue(sixth);
    stream.enqueue(fifth);
    resumeFlush();
    await ready;
    assert.deepEqual(sent, [2, 3, 4, 5, 6]);

    stream.enqueue(fifth);
    await commit(); // Simulate a missing notification for 7.
    stream.enqueue(await commit());
    await live.promise;
    assert.deepEqual(sent, [2, 3, 4, 5, 6, 7, 8]);
  });

async function serve(t) {
  const { app } = await import("../dist/app.js");
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/matches`;
}

test("public match listing isolates teams and replaces previous innings on rollover", async t => {
  const id = await fixture(t);
  const other = await fixture(t);
  const url = await serve(t);
  async function read() {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const { matches } = await response.json();
    assert.equal(matches.find(m => m.id === other).lastSeq, 0);
    return matches.find(m => m.id === id);
  }
  await persistDelivery(id, delivery({ wides: 1 }));
  for (let i = 0; i < 6; i++) await persistDelivery(id, delivery());
  const chase = await read();
  assert.equal(chase.lastSeq, 7);
  assert.equal(chase.currentInnings, 2);
  assert.deepEqual(chase.innings.map(i => [i.battingTeamId, i.runs, i.legalBalls]), [["a", 1, 6], ["b", 0, 0]]);
  await persistDelivery(id, delivery({ batRuns: 4 }));
  assert.equal((await read()).status, "COMPLETED");
  await persistDelivery(id, delivery());
  const fresh = await read();
  assert.equal(fresh.currentCycle, 2);
  assert.equal(fresh.lastSeq, 9);
  assert.deepEqual(fresh.innings.map(i => i.runs), [0]);
});

test("ball history validates the cursor and distinguishes unknown matches from empty history", async t => {
  const url = await serve(t);
  const id = await fixture(t);
  assert.deepEqual(await (await fetch(`${url}/${id}/balls`)).json(), { balls: [] });
  assert.equal((await fetch(`${url}/${randomUUID()}/balls`)).status, 404);
  assert.equal((await fetch(`${url}/bad!/balls`)).status, 400);
  for (const value of ["", "-1", "0.5", "1e2", "9007199254740992", "1&since=2"]) {
    assert.equal((await fetch(`${url}/${id}/balls?since=${value}`)).status, 400);
  }
});

test("HTTP history excludes the cursor, includes extras and saved lines, and spans cycles", async t => {
  const id = await fixture(t);
  const url = `${await serve(t)}/${id}/balls`;
  await persistDelivery(await fixture(t), delivery());
  await persistDelivery(id, delivery({ batRuns: 1 }));
  const wide = await persistDelivery(id, delivery({ wides: 1 }));
  await getPrisma().commentary.update({
    where: { ballId: wide.ball.id }, data: { status: "COMPLETED", text: "Wide!" },
  });
  for (let i = 0; i < 5; i++) await persistDelivery(id, delivery());
  await persistDelivery(id, delivery({ batRuns: 4 }));
  await persistDelivery(id, delivery());
  const all = await (await fetch(url)).json();
  assert.deepEqual(all.balls.map(b => b.seq), [1,2,3,4,5,6,7,8,9]);
  const response = await fetch(url + "?since=1");
  assert.equal(response.headers.get("cache-control"), "no-store");
  const { balls } = await response.json();
  assert.deepEqual(balls, all.balls.slice(1));
  assert.ok(balls.every(b => b.matchId === id && b.type === "ball"));
  assert.equal(balls[0].scoreAfter.legalBalls, 1);
  assert.equal(balls[0].scoreAfter.runs, 2);
  assert.equal(balls[0].commentary, "Wide!");
  assert.equal(balls.at(-2).innings, 2);
  assert.equal(balls.at(-1).cycleId, "c2");
  for (const since of [9, 10]) {
    assert.deepEqual(await (await fetch(url + "?since=" + since)).json(), { balls: [] });
  }
});
