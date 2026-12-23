import type { Prisma } from "../generated/prisma/client.js";

export async function ensureDemoMatch(tx: Prisma.TransactionClient) {
  const homeTeamId = "mumbai";
  const awayTeamId = "delhi";
  await tx.match.upsert({
    where: { id: "demo" },
    update: {},
    create: {
      id: "demo",
      title: "Mumbai vs Delhi",
      homeTeamId,
      awayTeamId,
      status: "LIVE",
      oversLimit: 20,
      innings: {
        create: {
          number: 1,
          battingTeamId: homeTeamId,
          bowlingTeamId: awayTeamId,
          status: "IN_PROGRESS",
        },
      },
    },
  });
}
