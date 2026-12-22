import { PrismaPg } from "@prisma/adapter-pg";
import { env } from "../config/env.js";
import { PrismaClient } from "../generated/prisma/client.js";

let client: PrismaClient | undefined;

export function getPrisma(): PrismaClient {
  if (client) return client;

  const connectionString = env.databaseUrl;
  const url = connectionString && URL.parse(connectionString);
  if (!url || !["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname) {
    throw new Error("Set DATABASE_URL to a PostgreSQL connection URL in backend/.env");
  }

  const adapter = new PrismaPg({ connectionString, connectionTimeoutMillis: 10000 });
  client = new PrismaClient({ adapter });
  return client;
}

export async function disconnectDatabase() {
  await client?.$disconnect();
  client = undefined;
}
