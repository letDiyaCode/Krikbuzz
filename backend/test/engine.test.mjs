import assert from "node:assert/strict";
import { test } from "node:test";
import { advanceMatch, startMatch, startNextCycle } from "../dist/engine/state.js";
import { generateDelivery } from "../dist/engine/generator.js";
import { formatOvers, runRate, scoreDelivery } from "../dist/engine/scoring.js";
import {
  completesOver, isInningsComplete, isLegalDelivery, isMatchComplete,
  isValidDelivery, shouldSwapEnds,
} from "../dist/engine/rules.js";

const dot = Object.freeze({
  strikerId: "a", nonStrikerId: "b", bowlerId: "c",
  batRuns: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0,
  dismissal: null, dismissedPlayerId: null,
});
const valid = changes => isValidDelivery({ ...dot, ...changes });

test("supported normal deliveries are legal", () => {
  for (const batRuns of [0, 1, 2, 3, 4, 6]) {
    const ball = { ...dot, batRuns };
    assert.ok(isValidDelivery(ball));
    assert.ok(isLegalDelivery(ball));
  }
});

for (const [extras, legal] of [
  [{ byes: 2 }, true], [{ legByes: 1 }, true], [{ wides: 3 }, false],
  [{ noBalls: 1 }, false], [{ noBalls: 1, batRuns: 6 }, false],
  [{ noBalls: 1, byes: 2 }, false], [{ noBalls: 1, legByes: 1 }, false],
]) {
  test(`extras ${JSON.stringify(extras)} have correct legality`, () => {
    assert.ok(valid(extras));
    assert.equal(isLegalDelivery({ ...dot, ...extras }), legal);
  });
}

test("rejects invalid quantities, contradictory extras and duplicate players", () => {
  for (const changes of [
    { batRuns: -1 }, { batRuns: 5 }, { byes: 0.5 }, { wides: -1 }, { noBalls: 2 },
    { wides: 1, batRuns: 1 }, { wides: 1, byes: 1 }, { wides: 1, noBalls: 1 },
    { byes: 1, legByes: 1 }, { batRuns: 1, legByes: 1 }, { batRuns: 2, byes: 1 },
    { strikerId: "b" }, { bowlerId: "" }, { nonStrikerId: "c" },
  ]) assert.equal(valid(changes), false, JSON.stringify(changes));
});

for (const dismissal of ["BOWLED", "CAUGHT", "LBW", "HIT_WICKET", "STUMPED", "RUN_OUT"]) {
  test(`${dismissal} restrictions on ordinary, wide and no-ball attempts`, () => {
    const wicket = { dismissal, dismissedPlayerId: "a" };
    assert.ok(valid(wicket));
    assert.equal(valid({ ...wicket, wides: 1 }), ["STUMPED", "HIT_WICKET", "RUN_OUT"].includes(dismissal));
    assert.equal(valid({ ...wicket, noBalls: 1 }), dismissal === "RUN_OUT");
    assert.equal(valid({ ...wicket, dismissedPlayerId: "b", batRuns: 1 }), dismissal === "RUN_OUT");
    assert.equal(valid({ ...wicket, dismissedPlayerId: "c" }), false);
    assert.equal(valid({ ...wicket, batRuns: 6 }), false);
  });
}

test("wickets require a supported dismissal and matching batter", () => {
  assert.ok(!valid({ dismissal: "CAUGHT" }));
  assert.ok(!valid({ dismissedPlayerId: "a" }));
  assert.ok(!valid({ dismissal: "TIMED_OUT", dismissedPlayerId: "a" }));
  assert.ok(!valid({ dismissal: "STUMPED", dismissedPlayerId: "a", wides: 2 }));
});

test("only the legal delivery at the over boundary ends the over", () => {
  for (const count of [0, 5, 7, 8]) assert.ok(!completesOver(count, true));
  for (const count of [6, 12, 120]) {
    assert.ok(completesOver(count, true));
    assert.ok(!completesOver(count, false));
  }
});

test("odd running runs and the end of the over each reverse the ends", () => {
  for (const runs of [0, 1, 2, 3]) {
    assert.equal(shouldSwapEnds(runs, false), runs % 2 === 1);
    assert.equal(shouldSwapEnds(runs, true), runs % 2 === 0);
  }
  assert.throws(() => shouldSwapEnds(-1, true), RangeError);
});

test("innings end at ten wickets, the legal-ball limit or a successful chase", () => {
  const state = { number: 1, wickets: 9, legalBalls: 119, runs: 100 };
  assert.ok(!isInningsComplete(state, 20, 100));
  assert.ok(isInningsComplete({ ...state, wickets: 10 }, 20));
  assert.ok(isInningsComplete({ ...state, legalBalls: 120 }, 20));
  const chase = { ...state, number: 2 };
  assert.ok(!isInningsComplete(chase, 20, 101));
  assert.ok(isInningsComplete(chase, 20, 100));
  assert.ok(isInningsComplete(chase, 20, 99));
});

test("only completion of the second innings ends a two-innings contest", () => {
  assert.ok(!isMatchComplete({ number: 1, status: "COMPLETED" }));
  assert.ok(!isMatchComplete({ number: 2, status: "IN_PROGRESS" }));
  assert.ok(isMatchComplete({ number: 2, status: "COMPLETED" }));
});

const players = Object.freeze({ strikerId: "a", nonStrikerId: "b", bowlerId: "c" });

test("one deterministic draw returns a fresh outcome without scoring or mutating inputs", () => {
  let calls = 0;
  const ball = generateDelivery(players, () => { calls++; return 0.4; });
  assert.equal(calls, 1);
  assert.deepEqual(ball, { ...dot, batRuns: 1 });
  assert.deepEqual(generateDelivery(players, () => 0.4), ball);
  assert.notEqual(generateDelivery(players, () => 0.4), ball);
});

test("weighted selection covers both ends and switches at the dot-ball boundary", () => {
  assert.deepEqual(generateDelivery(players, () => 0), dot);
  assert.equal(generateDelivery(players, () => 0.3).batRuns, 1);
  assert.equal(generateDelivery(players, () => 1 - Number.EPSILON).dismissal, "HIT_WICKET");
});

test("all weighted outcomes are valid and cover runs, extras and dismissals", () => {
  const runs = new Set();
  const wickets = new Set();
  const runOuts = new Set();
  const counts = { normal: 0, extras: 0, wickets: 0 };
  const extras = new Set();
  // Sample each weight unit at its midpoint, avoiding statistical test failures.
  for (let i = 0; i < 10000; i++) {
    const ball = generateDelivery(players, () => (i + 0.5) / 10000);
    assert.ok(isValidDelivery(ball));
    if (ball.dismissal) {
      counts.wickets++;
      wickets.add(ball.dismissal);
      if (ball.dismissal === "RUN_OUT") runOuts.add(ball.dismissedPlayerId);
    } else if (ball.wides || ball.noBalls || ball.byes || ball.legByes) {
      counts.extras++;
      for (const key of ["wides", "noBalls", "byes", "legByes"]) {
        if (ball[key]) extras.add(key);
      }
    } else {
      counts.normal++;
      runs.add(ball.batRuns);
    }
  }
  assert.deepEqual(counts, { normal: 8950, extras: 550, wickets: 500 });
  assert.deepEqual(runs, new Set([0, 1, 2, 3, 4, 6]));
  assert.deepEqual(extras, new Set(["wides", "noBalls", "byes", "legByes"]));
  assert.deepEqual(wickets, new Set(["BOWLED", "CAUGHT", "LBW", "RUN_OUT", "STUMPED", "HIT_WICKET"]));
  assert.deepEqual(runOuts, new Set(["a", "b"]));
});

test("generator rejects invalid players and random samples", () => {
  assert.throws(() => generateDelivery({ ...players, bowlerId: "a" }, () => 0), /Invalid players/);
  for (const value of [-1, 1, NaN, Infinity]) {
    assert.throws(() => generateDelivery(players, () => value), RangeError);
  }
});

const start = Object.freeze({ runs: 0, wickets: 0, legalBalls: 0 });

for (const [changes, total, bowler, legal, striker] of [
  [{}, 0, 0, true, "a"],
  [{ batRuns: 1 }, 1, 1, true, "b"],
  [{ batRuns: 2 }, 2, 2, true, "a"],
  [{ batRuns: 3 }, 3, 3, true, "b"],
  [{ batRuns: 4 }, 4, 4, true, "a"],
  [{ batRuns: 6 }, 6, 6, true, "a"],
  [{ wides: 1 }, 1, 1, false, "a"],
  [{ wides: 2 }, 2, 2, false, "b"],
  [{ wides: 5 }, 5, 5, false, "a"],
  [{ noBalls: 1, batRuns: 4 }, 5, 5, false, "a"],
  [{ noBalls: 1, batRuns: 1 }, 2, 2, false, "b"],
  [{ noBalls: 1, byes: 2 }, 3, 1, false, "a"],
  [{ noBalls: 1, legByes: 1 }, 2, 1, false, "b"],
  [{ byes: 1 }, 1, 0, true, "b"],
  [{ legByes: 2 }, 2, 0, true, "a"],
]) {
  test(`scores and assigns strike for ${JSON.stringify(changes)}`, () => {
    const ball = Object.freeze({ ...dot, ...changes });
    const result = scoreDelivery(start, ball);
    assert.deepEqual(result.delivery, { ...ball, totalRuns: total, bowlerRuns: bowler, legal });
    assert.equal(result.extraRuns, total - ball.batRuns);
    assert.deepEqual(result.score, { runs: total, wickets: 0, legalBalls: Number(legal) });
    assert.equal(result.nextStrikerId, striker);
    assert.equal(result.nextNonStrikerId, striker === "a" ? "b" : "a");
    assert.equal(result.overCompleted, false);
  });
}

test("eight attempts complete one over, with no duplicate completion on a wide", () => {
  let score = start;
  let strikerId = "a", nonStrikerId = "b";
  const attempts = [{}, { wides: 1 }, { batRuns: 1 }, { noBalls: 1 }, { batRuns: 4 },
    { byes: 1 }, {}, { batRuns: 2 }, { wides: 1 }];
  for (const [i, changes] of attempts.entries()) {
    const result = scoreDelivery(score, { ...dot, strikerId, nonStrikerId, ...changes });
    assert.equal(result.overCompleted, i === 7);
    score = result.score;
    strikerId = result.nextStrikerId;
    nonStrikerId = result.nextNonStrikerId;
  }
  assert.deepEqual(score, { runs: 11, legalBalls: 6, wickets: 0 });
  assert.equal(strikerId, "b");
});

test("single on sixth legal ball cancels the end change", () => {
  const result = scoreDelivery({ ...start, legalBalls: 5 }, { ...dot, batRuns: 1 });
  assert.equal(result.nextStrikerId, "a");
  assert.ok(result.overCompleted);
});

test("wicket on last legal ball leaves the new non-striker end vacant", () => {
  const result = scoreDelivery({ ...start, wickets: 9, legalBalls: 11 },
    { ...dot, dismissal: "CAUGHT", dismissedPlayerId: "a" });
  assert.deepEqual(result.score, { runs: 0, wickets: 10, legalBalls: 12 });
  assert.equal(result.nextStrikerId, "b");
  assert.equal(result.nextNonStrikerId, null);
});

test("stumping on a wide counts a wicket without advancing the over", () => {
  const result = scoreDelivery(start, { ...dot, wides: 1, dismissal: "STUMPED", dismissedPlayerId: "a" });
  assert.deepEqual(result.score, { runs: 1, wickets: 1, legalBalls: 0 });
  assert.equal(result.nextStrikerId, null);
});

test("crossing during a run-out changes ends without adding another run", () => {
  const ball = { ...dot, dismissal: "RUN_OUT", dismissedPlayerId: "b", batRuns: 1, noBalls: 1 };
  const first = scoreDelivery(start, ball);
  const crossed = scoreDelivery(start, ball, { crossedOnRunOut: true });
  assert.deepEqual(first.score, { runs: 2, wickets: 1, legalBalls: 0 });
  assert.deepEqual(crossed.score, first.score);
  assert.equal(first.nextStrikerId, null);
  assert.equal(crossed.nextStrikerId, "a");
});

test("overs and run rate use integer legal-ball counts", () => {
  assert.equal(formatOvers(29), "4.5");
  assert.equal(formatOvers(6), "1.0");
  assert.equal(runRate({ runs: 10, legalBalls: 8 }), 7.5);
  assert.equal(runRate({ runs: 2, legalBalls: 0 }), 0);
});

test("rejects invalid deliveries, impossible score inputs and unsafe totals", () => {
  assert.throws(() => scoreDelivery(start, { ...dot, wides: 1, batRuns: 2 }));
  assert.throws(() => scoreDelivery(start, dot, { crossedOnRunOut: true }));
  for (const changes of [{ runs: -1 }, { wickets: 10 }, { legalBalls: 1.2 }, { runs: Number.MAX_SAFE_INTEGER }]) {
    assert.throws(() => scoreDelivery({ ...start, ...changes }, { ...dot, batRuns: 1 }), RangeError);
  }
});

const fixture = Object.freeze({
  id: "demo", homeTeamId: "home", awayTeamId: "away", status: "SCHEDULED",
  oversLimit: 20, currentCycle: 1, currentInnings: 1, lastSeq: 0,
});

function play(state, changes = {}) {
  return advanceMatch(state, { ...dot, ...state.players, ...changes });
}

function dots(state, count) {
  for (let i = 0; i < count; i++) state = play(state).next;
  return state;
}

function chase(firstRuns = 0) {
  const opening = startMatch({ ...fixture, oversLimit: 1 });
  return dots(play(opening, { batRuns: firstRuns }).next, 5);
}

test("opens home innings and rejects premature resets and stale players", () => {
  const opening = startMatch(fixture);
  assert.equal(opening.match.status, "LIVE");
  assert.equal(opening.innings.battingTeamId, "home");
  assert.equal(opening.target, null);
  assert.throws(() => startNextCycle(opening));
  assert.throws(() => play(opening, { bowlerId: "stale" }));
  assert.throws(() => startMatch({ ...fixture, oversLimit: 0 }));
  assert.throws(() => startMatch({ ...fixture, awayTeamId: "home" }));
});

test("illegal attempts extend the over and only the sixth legal ball changes bowler", () => {
  const state = dots(startMatch(fixture), 5);
  const wide = play(state, { wides: 1 });
  const noBall = play(wide.next, { noBalls: 1 });
  const last = play(noBall.next);
  assert.equal(noBall.next.players.bowlerId, state.players.bowlerId);
  assert.equal(last.over, 1);
  assert.equal(last.deliveryInOver, 8);
  assert.notEqual(last.next.players.bowlerId, state.players.bowlerId);
  assert.equal(play(last.next).over, 2);
  assert.equal(play(last.next).deliveryInOver, 1);
  assert.equal(state.innings.legalBalls, 5);
  assert.equal(state.innings.runs, 0);
});

test("replacement fills the vacant end after last-ball wicket and non-striker run-out", () => {
  const state = dots(startMatch(fixture), 5);
  const { next } = play(state, { dismissal: "CAUGHT", dismissedPlayerId: "home:1" });
  assert.equal(next.players.strikerId, "home:2");
  assert.equal(next.players.nonStrikerId, "home:3");
  const runOut = play(next, { dismissal: "RUN_OUT", dismissedPlayerId: "home:3" });
  assert.equal(runOut.next.players.nonStrikerId, "home:4");
});

test("120 legal balls close the first innings and start a fresh chase", () => {
  const before = dots(startMatch(fixture), 119);
  const last = play(before, { batRuns: 6 });
  assert.equal(last.completedInnings.runs, 6);
  assert.equal(last.completedInnings.legalBalls, 120);
  assert.equal(last.completedInnings.status, "COMPLETED");
  assert.equal(last.next.target, 7);
  assert.equal(last.next.match.currentInnings, 2);
  assert.equal(last.next.innings.battingTeamId, "away");
  assert.equal(last.next.innings.bowlingTeamId, "home");
  assert.equal(last.next.innings.legalBalls, 0);
  assert.equal(last.next.attemptsInOver, 0);
});

test("all out ends either innings mid-over without a twelfth batter", () => {
  let state = play(startMatch(fixture), { batRuns: 1 }).next;
  for (let innings = 1; innings <= 2; innings++) {
    const batters = new Set();
    for (let i = 0; i < 10; i++) {
      const { strikerId, nonStrikerId } = state.players;
      batters.add(strikerId).add(nonStrikerId);
      const event = play(state, { dismissal: "BOWLED", dismissedPlayerId: strikerId });
      state = event.next;
      if (i === 9) assert.equal(event.completedInnings.wickets, 10);
    }
    assert.equal(batters.size, 11);
  }
  assert.equal(state.result.winnerTeamId, "home");
  assert.equal(state.players, null);
});

test("a winning wide or no-ball stops play immediately", () => {
  for (const ball of [{ wides: 2 }, { noBalls: 1, batRuns: 4 },
    { wides: 1, dismissal: "STUMPED", dismissedPlayerId: "away:1" }]) {
    const event = play(chase(), ball);
    assert.deepEqual(event.scored.score, { runs: 1, legalBalls: 0, wickets: 0 });
    assert.equal(event.next.result.winnerTeamId, "away");
  }
});

test("chase stops at winning run but credits a full winning boundary", () => {
  assert.equal(play(chase(), { batRuns: 3 }).next.innings.runs, 1);
  assert.equal(play(chase(), { batRuns: 6 }).next.innings.runs, 6);
  assert.equal(play(chase(2), { batRuns: 2 }).next.match.status, "LIVE");
});

test("over limit can produce a defended win or a tie", () => {
  assert.equal(dots(chase(4), 6).result.winnerTeamId, "home");
  assert.deepEqual(dots(chase(), 6).result, { winnerTeamId: null });
});

test("completed match rejects play and restarts explicitly with the same stream cursor", () => {
  const end = dots(chase(), 6);
  assert.equal(end.match.status, "COMPLETED");
  assert.throws(() => play(end));
  const fresh = startNextCycle({ ...end, match: { ...end.match, lastSeq: 12 } });
  assert.equal(fresh.match.id, "demo");
  assert.equal(fresh.match.lastSeq, 12);
  assert.equal(fresh.match.currentCycle, 2);
  assert.equal(fresh.innings.cycle, 2);
  assert.equal(fresh.innings.number, 1);
  assert.equal(fresh.result, null);
  assert.equal(fresh.target, null);
  assert.equal(end.innings.status, "COMPLETED");
});
