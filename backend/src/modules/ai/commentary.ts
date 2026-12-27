import { env } from "../../config/env.js";
import { getPrisma } from "../../database/prisma.js";
import type { Ball } from "../../generated/prisma/client.js";
import { commentaryDelay, generateLine } from "./gemini.js";

export type CommentaryEvent = {
  type: "commentary"; matchId: string; ballSeq: number; text: string;
};
const listeners = new Set<(event: CommentaryEvent) => void>();

export function onCommentarySaved(listener: (event: CommentaryEvent) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function commentary(ball: Ball) {
  const { batRuns, wides, noBalls, byes, legByes, dismissal, totalRuns } = ball;
  const extras = [[wides, "wide"], [noBalls, "no-ball"], [byes, "bye"], [legByes, "leg bye"]] as const;
  const parts: string[] = [];
  if (dismissal) parts.push(`Wicket! ${dismissal.toLowerCase().replaceAll("_", " ")}`);
  if (batRuns) parts.push(batRuns === 6 ? "Six!" : batRuns === 4 ? "Four!" : `${batRuns} off the bat`);
  for (const [count, name] of extras) {
    if (count) parts.push(`${count} ${name}${count === 1 ? "" : "s"}`);
  }
  const outcome = parts.join(", ") || "Dot ball";
  const line = await generateLine(
    "Write one short natural English cricket commentary sentence, starting with the exact outcome provided. " +
    "Use only this ball. No names, other numbers, match context, shot details, locations or predictions. Maximum 140 characters.",
    { outcome, batRuns, wides, noBalls, byes, legByes, dismissal, totalRuns },
  );
  // If the model changes the result or adds figures, keep only the verified outcome.
  const suffix = line.slice(outcome.length);
  if (!line.startsWith(outcome) || line.length > 140 || /[<>\d]|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|hundred)\b/i.test(suffix)) {
    return outcome;
  }
  return line;
}

// availableAt is the retry deadline or lease expiry. attempts fences stale workers.
export async function processCommentary(matchId?: string) {
  const db = getPrisma();
  const now = new Date();
  const due = { status: { not: "COMPLETED" as const }, availableAt: { lte: now } };
  const jobs = await db.commentary.findMany({
    where: matchId ? { ...due, ball: { matchId } } : due,
    orderBy: [{ availableAt: "asc" }, { id: "asc" }], take: 3, include: { ball: true },
  });
  const results = await Promise.allSettled(jobs.map(async ({ id, attempts, ball }) => {
    const claim = await db.commentary.updateMany({
      where: { ...due, id, attempts },
      data: { status: "PROCESSING", attempts: { increment: 1 }, availableAt: new Date(Date.now() + 30_000) },
    });
    if (!claim.count) return;
    const where = { id, status: "PROCESSING" as const, attempts: attempts + 1 };
    let text;
    try {
      text = await commentary(ball);
    } catch {
      const delay = Math.min(3600, 5 * 2 ** Math.min(attempts, 10));
      await db.commentary.updateMany({
        where, data: { status: "FAILED", availableAt: new Date(Date.now() + delay * 1000) },
      });
      console.warn("Commentary deferred", ball.matchId, ball.seq);
      return;
    }
    const saved = await db.commentary.updateMany({ where, data: { status: "COMPLETED", text } });
    if (!saved.count) return;
    for (const notify of listeners) {
      try {
        notify({ type: "commentary", matchId: ball.matchId, ballSeq: ball.seq, text });
      } catch {
        console.error("Commentary notification failed", ball.matchId, ball.seq);
      }
    }
  }));
  if (results.some(result => result.status === "rejected")) throw new Error("Commentary storage failure");
}

export function startCommentaryWorker() {
  if (!env.databaseUrl || !env.geminiKey) {
    console.warn("Commentary paused until DATABASE_URL and GEMINI_API_KEY are configured");
    return async () => {};
  }
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  async function tick() {
    try {
      if (!commentaryDelay()) await processCommentary();
    } catch {
      console.error("Commentary polling failed");
    }
    if (!stopped) timer = setTimeout(() => { running = tick(); }, Math.max(1000, commentaryDelay()));
  }
  let running = tick();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
