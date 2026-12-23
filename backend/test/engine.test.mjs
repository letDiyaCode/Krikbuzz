import assert from "node:assert/strict";
import { test } from "node:test";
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
