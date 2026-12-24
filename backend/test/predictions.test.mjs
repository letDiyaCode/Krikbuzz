import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "../dist/errors/ApiError.js";
import {
  classifyOverRuns, parsePredictionBucket, scorePrediction,
} from "../dist/modules/predictions/domain.js";

const invalid = code => error =>
  error instanceof ApiError && error.status === 400 && error.code === code;

test("accepts all three exact bucket strings", () => {
  for (const bucket of ["0-5", "6-10", "11+"]) {
    assert.equal(parsePredictionBucket(bucket), bucket);
  }
});

test("rejects missing, padded, unsupported and non-string buckets", () => {
  for (const bucket of [undefined, null, "", " ", "0-5 ", " 6-10", "11+\n", "0–5",
    "11", "5-10", "ZERO_TO_FIVE", "eleven_plus", 11, false, ["0-5"], {}]) {
    assert.throws(() => parsePredictionBucket(bucket), invalid("INVALID_BUCKET"));
  }
});

for (const [runs, bucket] of [
  [0, "0-5"], [5, "0-5"], [6, "6-10"], [10, "6-10"], [11, "11+"], [20, "11+"], [42, "11+"],
]) {
  test(`${runs} team runs classify as ${bucket}`, () => {
    assert.equal(classifyOverRuns(runs), bucket);
  });
}

test("extras can move the batting team into a higher bucket", () => {
  const batRuns = 9, wides = 1, legByes = 1;
  assert.equal(classifyOverRuns(batRuns + wides + legByes), "11+");
});

test("rejects invalid run totals without coercion", () => {
  for (const runs of [-1, 5.5, 10.1, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, "6", null, undefined]) {
    assert.throws(() => classifyOverRuns(runs), invalid("INVALID_OVER_RUNS"));
  }
});

for (const [predicted, actual, points] of [
  ["0-5", "0-5", 10], ["0-5", "6-10", 3], ["0-5", "11+", 0],
  ["6-10", "0-5", 3], ["6-10", "6-10", 10], ["6-10", "11+", 3],
  ["11+", "0-5", 0], ["11+", "6-10", 3], ["11+", "11+", 10],
]) {
  test(`prediction ${predicted} against ${actual} earns ${points}`, () => {
    assert.equal(scorePrediction(predicted, actual), points);
  });
}

test("invalid scoring inputs cannot earn points even if identical", () => {
  for (const pair of [["bad", "0-5"], ["11+", null], ["bad", "bad"]]) {
    assert.throws(() => scorePrediction(...pair), invalid("INVALID_BUCKET"));
  }
});
