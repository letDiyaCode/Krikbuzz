import type { Ball, Prisma } from "../../generated/prisma/client.js";
import { databaseBuckets } from "./buckets.js";
import { classifyOverRuns, parsePredictionBucket, scorePrediction } from "./domain.js";

// Called inside the locked delivery transaction after inserting the closing ball.
export async function settlePredictions(
  tx: Prisma.TransactionClient,
  { matchId, inningsId, over }: Pick<Ball, "matchId" | "inningsId" | "over">,
  overCompleted: boolean,
  inningsCompleted: boolean,
) {
  const pending = { matchId, inningsId, status: "PENDING" } as const;
  const settledAt = new Date();

  if (overCompleted) {
    const totals = await tx.ball.aggregate({
      where: { matchId, inningsId, over },
      _sum: { totalRuns: true },
    });
    if (totals._sum.totalRuns === null) throw new Error("Completed over has no deliveries");
    const actual = classifyOverRuns(totals._sum.totalRuns);

    // At most three updates regardless of fan count. Retries skip settled rows.
    for (const [value, bucket] of Object.entries(databaseBuckets)) {
      const points = scorePrediction(parsePredictionBucket(value), actual);
      await tx.prediction.updateMany({
        where: { ...pending, over, bucket },
        data: { status: "SETTLED", points, settledAt },
      });
    }
  }

  if (inningsCompleted) {
    // A partial final over and any later unplayed overs have no score.
    await tx.prediction.updateMany({
      where: { ...pending, over: overCompleted ? { gt: over } : { gte: over } },
      data: { status: "VOID", points: null, settledAt },
    });
  }
}
