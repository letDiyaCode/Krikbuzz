import { z } from "zod";
import { ApiError } from "../../errors/ApiError.js";

// Order defines adjacency for scoring.
const buckets = ["0-5", "6-10", "11+"] as const;
const bucketSchema = z.enum(buckets);
export type PredictionBucket = typeof buckets[number];
export type PredictionPoints = 0 | 3 | 10;

export function parsePredictionBucket(value: unknown): PredictionBucket {
  const result = bucketSchema.safeParse(value);
  if (!result.success) {
    throw new ApiError(400, "INVALID_BUCKET", "Bucket must be exactly 0-5, 6-10 or 11+.");
  }
  return result.data;
}

// Pass the sum of Ball.totalRuns for every attempt in the over, including extras.
export function classifyOverRuns(totalRuns: number): PredictionBucket {
  if (!Number.isSafeInteger(totalRuns) || totalRuns < 0) {
    throw new ApiError(400, "INVALID_OVER_RUNS", "Over runs must be a nonnegative safe integer.");
  }
  if (totalRuns <= 5) return "0-5";
  if (totalRuns <= 10) return "6-10";
  return "11+";
}

export function scorePrediction(predicted: PredictionBucket, actual: PredictionBucket): PredictionPoints {
  const predictedIndex = buckets.indexOf(parsePredictionBucket(predicted));
  const actualIndex = buckets.indexOf(parsePredictionBucket(actual));
  const distance = Math.abs(predictedIndex - actualIndex);
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}
