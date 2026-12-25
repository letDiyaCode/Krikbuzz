import { z } from "zod";
import { getPrisma } from "../../database/prisma.js";
import { INNINGS_PER_MATCH } from "../../engine/rules.js";
import { ApiError } from "../../errors/ApiError.js";
import { Prisma } from "../../generated/prisma/client.js";
import { databaseBuckets } from "./buckets.js";
import { parsePredictionBucket } from "./domain.js";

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
      const openingPick = cycleId === `c${match.currentCycle + 1}` && innings === 1 && over === 1;
      if (cycleId && cycleId !== `c${match.currentCycle}` && !openingPick) {
        throw new ApiError(409, "STALE_CYCLE", "The match cycle has changed.");
      }

      const current = await tx.innings.findUnique({
        where: { matchId_cycle_number: { matchId, cycle: match.currentCycle, number: match.currentInnings } },
        select: {
          id: true, status: true,
          balls: { orderBy: { over: "desc" }, take: 1, select: { over: true } },
        },
      });
      const lastOver = current?.balls[0]?.over ?? 0;
      let inningsId: string;
      if (openingPick) {
        // The next cycle becomes the next available target once the final chase over locks.
        const finalOver = match.status === "LIVE" && current?.status === "IN_PROGRESS" &&
          lastOver === match.oversLimit;
        const completed = match.status === "COMPLETED" && current?.status === "COMPLETED";
        if (match.currentInnings !== INNINGS_PER_MATCH || !(finalOver || completed)) {
          throw new ApiError(409, "TARGET_UNAVAILABLE", "The next match is not open for predictions yet.");
        }
        const cycle = match.currentCycle + 1;
        const opening = await tx.innings.upsert({
          where: { matchId_cycle_number: { matchId, cycle, number: 1 } },
          create: {
            matchId, cycle, number: 1, status: "PENDING",
            battingTeamId: match.homeTeamId, bowlingTeamId: match.awayTeamId,
          },
          update: {},
          select: { id: true, status: true },
        });
        if (opening.status !== "PENDING") {
          throw new ApiError(409, "OVER_LOCKED", "This over has started.");
        }
        inningsId = opening.id;
      } else {
        if (match.status !== "LIVE" || innings !== match.currentInnings ||
            over > match.oversLimit || current?.status !== "IN_PROGRESS") {
          throw new ApiError(409, "TARGET_UNAVAILABLE", "This innings or over is unavailable.");
        }
        // Even an illegal first delivery locks its over.
        if (over <= lastOver) throw new ApiError(409, "OVER_LOCKED", "This over has started.");
        if (over !== lastOver + 1) {
          throw new ApiError(409, "TARGET_UNAVAILABLE", "Predict only the next unstarted over.");
        }
        inningsId = current.id;
      }

      const prediction = await tx.prediction.create({
        data: { userId, matchId, inningsId, over, bucket: databaseBuckets[bucket] },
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
