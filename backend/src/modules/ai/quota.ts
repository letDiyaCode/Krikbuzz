import { getPrisma } from "../../database/prisma.js";

export type GeminiFeature =
  | "commentary"
  | "chat"
  | "askAi"
  | "highlights";

const FEATURE_LIMITS: Record<GeminiFeature, number> = {
  commentary: 100,
  chat: 200,
  askAi: 120,
  highlights: 50,
};

const DAILY_LIMIT = 500;
const NORMAL_DAILY_LIMIT = 470;
const MINUTE_LIMIT = 15;

function pacificDay(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const values = Object.fromEntries(
    parts.map(part => [part.type, part.value]),
  );

  return `${values.year}-${values.month}-${values.day}`;
}

function millisecondsUntilPacificMidnight() {
  const now = new Date();
  const currentDay = pacificDay(now);

  let low = now.getTime();
  let high = low + 36 * 60 * 60 * 1000;

  while (high - low > 1000) {
    const mid = Math.floor((low + high) / 2);
    if (pacificDay(new Date(mid)) === currentDay) low = mid;
    else high = mid;
  }

  return high - now.getTime();
}

export async function reserveGeminiRequest(
  feature: GeminiFeature,
  emergency = false,
) {
  const db = getPrisma();
  const day = pacificDay();
  const now = new Date();

  return db.$transaction(async tx => {
    // Serialize quota reservations across all backend instances.
    await tx.$queryRaw`
      SELECT 1 AS locked FROM pg_advisory_xact_lock(741852963)
    `;

    // Keep the request ledger small.
    await tx.$executeRaw`
      DELETE FROM "GeminiQuotaRequest"
      WHERE "createdAt" < NOW() - INTERVAL '3 days'
    `;

    const daily = await tx.$queryRaw<
      { total: bigint; featureCount: bigint }[]
    >`
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE "feature" = ${feature}) AS "featureCount"
      FROM "GeminiQuotaRequest"
      WHERE "quotaDay" = ${day}
    `;

    const minute = await tx.$queryRaw<
      { count: bigint }[]
    >`
      SELECT COUNT(*) AS count
      FROM "GeminiQuotaRequest"
      WHERE "createdAt" > NOW() - INTERVAL '60 seconds'
    `;

    const totalUsed = Number(daily[0].total);
    const featureUsed = Number(daily[0].featureCount);
    const minuteUsed = Number(minute[0].count);

    if (featureUsed >= FEATURE_LIMITS[feature]) {
      return {
        allowed: false,
        reason: "FEATURE_DAILY_LIMIT",
        retryAfterMs: millisecondsUntilPacificMidnight(),
      };
    }

    if (totalUsed >= NORMAL_DAILY_LIMIT) {
      return {
        allowed: false,
        reason: "DAILY_LIMIT",
        retryAfterMs: millisecondsUntilPacificMidnight(),
      };
    }

    if (totalUsed >= DAILY_LIMIT) {
      return {
        allowed: false,
        reason: "TOTAL_DAILY_LIMIT",
        retryAfterMs: millisecondsUntilPacificMidnight(),
      };
    }

    if (minuteUsed >= MINUTE_LIMIT) {
      return {
        allowed: false,
        reason: "MINUTE_LIMIT",
        retryAfterMs: 60_000,
      };
    }

    await tx.$executeRaw`
      INSERT INTO "GeminiQuotaRequest" ("quotaDay", "feature")
      VALUES (${day}, ${feature})
    `;

    return {
      allowed: true,
      reason: null,
      retryAfterMs: 0,
    };
  });
}