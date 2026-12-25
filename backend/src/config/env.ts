import { loadEnvFile } from "node:process";

try {
  loadEnvFile(new URL("../../.env", import.meta.url));
} catch (error) {
  // Hosting providers may supply all variables without a local file.
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const nodeEnv = process.env.NODE_ENV ?? "development";
if (nodeEnv !== "development" && nodeEnv !== "test" && nodeEnv !== "production") {
  throw new Error("NODE_ENV must be development, test or production");
}

const port = process.env.PORT ?? "4000";
if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
  throw new Error("PORT must be an integer from 1 to 65535");
}

const origin = process.env.FRONTEND_ORIGIN ??
  (nodeEnv === "production" ? "" : "http://localhost:3000");
const url = URL.parse(origin);
if (!url || !["http:", "https:"].includes(url.protocol) ||
    url.username || url.password || url.pathname !== "/" ||
    url.search || url.hash) {
  throw new Error("FRONTEND_ORIGIN must be a single HTTP or HTTPS origin without a path");
}

const redisUrl = process.env.REDIS_URL?.trim();
if (redisUrl) {
  const redis = URL.parse(redisUrl);
  if (!redis?.hostname || !["redis:", "rediss:"].includes(redis.protocol)) {
    throw new Error("REDIS_URL must be a redis:// or rediss:// URL with a host");
  }
}
const simulator = process.env.SIMULATOR_ENABLED ?? "true";
if (!["true", "false"].includes(simulator)) throw new Error("SIMULATOR_ENABLED must be true or false");

export const env = {
  redisUrl,
  simulatorEnabled: simulator === "true",
  geminiKey: process.env.GEMINI_API_KEY?.trim(),
  geminiModel: process.env.GEMINI_MODEL?.trim() || "gemini-3.1-flash-lite",
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: process.env.JWT_SECRET,
  nodeEnv,
  port: Number(port),
  frontendOrigin: url.origin,
} as const;
