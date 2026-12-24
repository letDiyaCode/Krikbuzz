import { PredictionBucket as DbBucket } from "../../generated/prisma/enums.js";
import type { PredictionBucket } from "./domain.js";

export const databaseBuckets = {
  "0-5": DbBucket.ZERO_TO_FIVE,
  "6-10": DbBucket.SIX_TO_TEN,
  "11+": DbBucket.ELEVEN_PLUS,
} satisfies Record<PredictionBucket, DbBucket>;
