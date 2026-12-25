import { sendNotification } from "web-push";
import { env } from "../../config/env.js";
import { getPrisma } from "../../database/prisma.js";

type Wicket = {
  deviceId: string; matchId: string; cursor: number; seq: number; title: string;
  dismissal: string; dismissedPlayerId: string | null; over: number; innings: number;
};

// PostgreSQL is the queue. Read each device's next recent wicket, including after a restart.
export async function processWickets(send = sendNotification) {
  const vapidDetails = env.vapid;
  if (!vapidDetails) return;
  const db = getPrisma();
  const cutoff = new Date(Date.now() - 120_000);
  const due = await db.$queryRaw<Wicket[]>`
    SELECT a."deviceId", a."matchId", a.cursor, m.title, b.seq, b.dismissal::text,
           b."dismissedPlayerId", b."over", i.number AS innings
    FROM "WicketAlert" a
    JOIN "Match" m ON m.id = a."matchId"
    CROSS JOIN LATERAL (
      SELECT * FROM "Ball" WHERE "matchId" = a."matchId" AND seq > a.cursor
        AND dismissal IS NOT NULL AND "createdAt" > ${cutoff}
      ORDER BY seq LIMIT 1
    ) b
    JOIN "Innings" i ON i.id = b."inningsId"
    ORDER BY b."createdAt", a."deviceId" LIMIT 20`;

  const results = await Promise.allSettled(due.map(async wicket => {
    const { deviceId, matchId, cursor, seq } = wicket;
    // Claim before sending. Never retry ambiguous push acknowledgements across workers.
    const claimed = await db.wicketAlert.updateMany({
      where: { deviceId, matchId, cursor }, data: { cursor: seq },
    });
    if (!claimed.count) return;
    const device = await db.pushDevice.findUnique({ where: { id: deviceId } });
    if (!device) return;
    const { endpoint, p256dh, auth } = device;
    const payload = JSON.stringify({
      matchId, seq, title: `Wicket · ${wicket.title.slice(0, 100)}`,
      body: `Innings ${wicket.innings}, over ${wicket.over}: ${wicket.dismissedPlayerId ?? "Batter"} out (${wicket.dismissal.toLowerCase().replaceAll("_", " ")}).`,
    });
    try {
      await send({ endpoint, keys: { p256dh, auth } }, payload, { vapidDetails, TTL: 120, timeout: 5000 });
    } catch (error) {
      const status = (error as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
        await db.pushDevice.deleteMany({ where: { id: deviceId, p256dh, auth } });
      } else {
        console.warn("Wicket push failed", matchId, seq, status ?? "network");
      }
    }
  }));
  if (results.some(result => result.status === "rejected")) throw new Error("Wicket alert storage failure");
  return due.length;
}

export function startWicketWorker() {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  async function tick() {
    let delay = 1000;
    try {
      if (await processWickets() === 20) delay = 0;
    } catch {
      console.error("Wicket alert polling failed");
    }
    if (!stopped) timer = setTimeout(() => { running = tick(); }, delay);
  }
  let running = tick();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
