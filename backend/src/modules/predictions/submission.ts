import { z } from "zod";
import { getPrisma } from "../../database/prisma.js";
import { INNINGS_PER_MATCH } from "../../engine/rules.js";
import { ApiError } from "../../errors/ApiError.js";
import { Prisma, PredictionBucket as DbBucket } from "../../generated/prisma/client.js";
import { parsePredictionBucket, type PredictionBucket } from "./domain.js";

const databaseBuckets = {
  "0-5": DbBucket.ZERO_TO_FIVE,
  "6-10": DbBucket.SIX_TO_TEN,
  "11+": DbBucket.ELEVEN_PLUS,
} satisfies Record<PredictionBucket, DbBucket>;

const submission = z.strictObject({
  innings: z.int().min(1).max(INNINGS_PER_MATCH),
  over: z.int().positive(),
  bucket: z.unknown(),
  cycleId: z.string().regex(/^c[1-9]\d*$/).optional(),
});

export async function submitPrediction(matchId: string, userId: string, body: unknown) {
  const input = submission.safeParse(body);
  if (!input.success) {
    throw new ApiError(400, "INVALID_PREDICTION", "Provide a valid innings, over and bucket.");
  }
  const { innings, over, cycleId } = input.data;
  const bucket = parsePredictionBucket(input.data.bucket);

  try {
    return await getPrisma().$transaction(async tx => {
      // Use the same lock as commitDelivery so a ball cannot start the over
      // between checking its eligibility and inserting the prediction.
      await tx.$queryRaw`SELECT id FROM "Match" WHERE id = ${matchId} FOR UPDATE`;
      const match = await tx.match.findUnique({ where: { id: matchId } });
      if (!match) throw new ApiError(404, "MATCH_NOT_FOUND", "Match not found.");
      if (cycleId && cycleId !== `c${match.currentCycle}`) {
        throw new ApiError(409, "STALE_CYCLE", "The match cycle has changed.");
      }
      if (match.status !== "LIVE" || innings !== match.currentInnings || over > match.oversLimit) {
        throw new ApiError(409, "TARGET_UNAVAILABLE", "This innings or over is unavailable.");
      }

      const current = await tx.innings.findUnique({
        where: { matchId_cycle_number: { matchId, cycle: match.currentCycle, number: innings } },
        select: {
          id: true, status: true,
          balls: { orderBy: { over: "desc" }, take: 1, select: { over: true } },
        },
      });
      if (current?.status !== "IN_PROGRESS") {
        throw new ApiError(409, "TARGET_UNAVAILABLE", "This innings is unavailable.");
      }
      // Even an illegal first delivery locks its over.
      const nextOver = (current.balls[0]?.over ?? 0) + 1;
      if (over < nextOver) throw new ApiError(409, "OVER_LOCKED", "This over has started.");
      if (over !== nextOver) {
        throw new ApiError(409, "TARGET_UNAVAILABLE", "Predict only the next unstarted over.");
      }

      const prediction = await tx.prediction.create({
        data: { userId, matchId, inningsId: current.id, over, bucket: databaseBuckets[bucket] },
        select: { id: true, status: true },
      });
      return { id: prediction.id, innings, over, bucket, status: prediction.status.toLowerCase() };
    }, { isolationLevel: "ReadCommitted" });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ApiError(409, "DUPLICATE_PREDICTION", "You already predicted this over.");
    }
    throw error;
  }
}
