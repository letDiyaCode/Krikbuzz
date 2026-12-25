import { ECDH } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { env } from "../../config/env.js";
import { getPrisma } from "../../database/prisma.js";
import { ApiError } from "../../errors/ApiError.js";
import { authenticate } from "../../middleware/authenticate.js";

// The server makes an outbound request to this address. Accept only browser push services.
const endpoint = z.string().max(2048).refine(value => {
  const url = URL.parse(value);
  if (!url || url.href !== value || url.protocol !== "https:" || url.port ||
      url.username || url.password || url.hash || url.pathname === "/") return false;
  return ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"].includes(url.hostname)
    || /^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname);
});

const subscription = z.strictObject({
  endpoint,
  expirationTime: z.number().nullable().optional(),
  keys: z.strictObject({
    auth: z.base64url().length(22),
    p256dh: z.base64url().length(87).refine(value => {
      try {
        const key = Buffer.from(value, "base64url");
        const point = ECDH.convertKey(key, "prime256v1");
        return Buffer.isBuffer(point) && point.equals(key);
      } catch { return false; }
    }),
  }),
});
const input = z.strictObject({ action: z.enum(["enable", "disable", "status"]), subscription });

export const notificationRouter = Router();

notificationRouter.get("/:id/wicket-alerts/key", authenticate, (_req, res) => {
  res.set("Cache-Control", "no-store").json({ publicKey: env.vapid?.publicKey ?? null });
});

notificationRouter.post("/:id/wicket-alerts", authenticate, async (req, res) => {
  const matchId = req.params.id;
  const userId = req.auth!.userId;
  const parsed = input.safeParse(req.body);
  if (!parsed.success || typeof matchId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(matchId)) {
    throw new ApiError(400, "INVALID_SUBSCRIPTION", "Invalid match or browser subscription.");
  }
  const { action, subscription: { endpoint, keys, expirationTime } } = parsed.data;
  if (action === "enable") {
    if (!env.vapid) throw new ApiError(503, "PUSH_DISABLED", "Wicket alerts are unavailable.");
    if (expirationTime != null && expirationTime <= Date.now()) {
      throw new ApiError(400, "EXPIRED_SUBSCRIPTION", "This browser subscription has expired.");
    }
  }

  const result = await getPrisma().$transaction(async tx => {
    // Serialize changes to the same device, including concurrent first registrations.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${endpoint}, 0))`;
    const match = await tx.match.findUnique({ where: { id: matchId }, select: { lastSeq: true } });
    if (!match) throw new ApiError(404, "MATCH_NOT_FOUND", "Match not found.");
    let device = await tx.pushDevice.findUnique({ where: { endpoint } });
    if (device && device.userId !== userId) {
      if (action === "enable") throw new ApiError(409, "DEVICE_UNAVAILABLE", "This browser subscription is unavailable.");
      return { enabled: false };
    }
    if (action === "enable") {
      device = await tx.pushDevice.upsert({
        where: { endpoint }, create: { endpoint, userId, ...keys }, update: keys,
      });
      const key = { deviceId: device.id, matchId };
      await tx.wicketAlert.upsert({
        where: { deviceId_matchId: key }, create: { ...key, cursor: match.lastSeq }, update: {},
      });
      return { enabled: true };
    }
    if (!device) return { enabled: false };
    const key = { deviceId: device.id, matchId };
    if (action === "status") {
      return { enabled: !!await tx.wicketAlert.findUnique({ where: { deviceId_matchId: key } }) };
    }
    await tx.wicketAlert.deleteMany({ where: key });
    const removed = await tx.pushDevice.deleteMany({ where: { id: device.id, userId, alerts: { none: {} } } });
    return { enabled: false, unsubscribe: removed.count === 1 };
  });
  res.set("Cache-Control", "no-store").json(result);
});
