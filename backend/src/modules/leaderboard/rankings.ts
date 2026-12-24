import { getPrisma } from "../../database/prisma.js";
import { ApiError } from "../../errors/ApiError.js";

export async function getLeaderboard(matchId: string) {
  // Keep the cycle and both innings consistent if a new match starts mid-read.
  return getPrisma().$transaction(async tx => {
    const match = await tx.match.findUnique({
      where: { id: matchId }, select: { currentCycle: true },
    });
    if (!match) throw new ApiError(404, "MATCH_NOT_FOUND", "Match not found.");

    const totals = await tx.prediction.groupBy({
      by: ["userId"],
      where: { matchId, status: "SETTLED", innings: { cycle: match.currentCycle } },
      _sum: { points: true },
      orderBy: [{ _sum: { points: "desc" } }, { userId: "asc" }],
    });
    const users = await tx.user.findMany({
      where: { id: { in: totals.map(row => row.userId) } },
      select: { id: true, name: true },
    });
    const names = new Map(users.map(user => [user.id, user.name]));
    return totals.map(({ userId, _sum }, index) => ({
      rank: index + 1, userId, name: names.get(userId)!, points: _sum.points ?? 0,
    }));
  }, { isolationLevel: "RepeatableRead" });
}
