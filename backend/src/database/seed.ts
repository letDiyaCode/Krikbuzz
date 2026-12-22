import bcrypt from "bcrypt";
import { env } from "../config/env.js";
import { disconnectDatabase, getPrisma } from "./prisma.js";

function password(key: string): string {
  const value = process.env[key];
  if (!value || value.trim().length < 12 || Buffer.byteLength(value) > 72) {
    throw new Error(`${key} must contain at least 12 characters and at most 72 bytes.`);
  }
  return value;
}

async function seed() {
  if (env.nodeEnv !== "development") {
    throw new Error("Development seed requires NODE_ENV=development.");
  }

  const fan = password("SEED_FAN_PASSWORD");
  const admin = password("SEED_ADMIN_PASSWORD");
  if (fan === admin) throw new Error("Use different fan and admin passwords.");

  const db = getPrisma();
  // Hash before opening the transaction to keep database locks short.
  const [fanHash, adminHash] = await Promise.all([bcrypt.hash(fan, 12), bcrypt.hash(admin, 12)]);
  const accounts = [
    { email: "fan@example.test", name: "Demo Fan", role: "FAN", passwordHash: fanHash },
    { email: "admin@example.test", name: "Demo Admin", role: "ADMIN", passwordHash: adminHash },
  ] as const;

  await db.$transaction(async (tx) => {
    for (const account of accounts) {
      const user = await tx.user.upsert({
        where: { email: account.email },
        create: account,
        update: {},
        select: { role: true },
      });
      // Never promote an existing account or replace credentials during a rerun.
      if (user.role !== account.role) {
        throw new Error(`Seed role conflict for ${account.email}. No changes saved.`);
      }
    }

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
  });
  console.info("Development seed complete. Existing accounts and match state preserved.");
}

try {
  await seed();
} finally {
  await disconnectDatabase();
}
