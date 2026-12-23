import assert from "node:assert/strict";
import { test } from "node:test";
import { generateDelivery } from "../dist/engine/generator.js";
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
