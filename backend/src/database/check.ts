import { disconnectDatabase, getPrisma } from "./prisma.js";

try {
  const db = getPrisma();
  await db.$connect();
  await db.$queryRaw`SELECT 1`;
  console.info("PostgreSQL connection verified.");
} catch {
  console.error("PostgreSQL check failed. Check DATABASE_URL, credentials, TLS and network access.");
  process.exitCode = 1;
} finally {
  await disconnectDatabase();
}
