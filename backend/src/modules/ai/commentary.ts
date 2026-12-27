import { env } from "../../config/env.js";
import { getPrisma } from "../../database/prisma.js";
import type { Ball } from "../../generated/prisma/client.js";
import { commentaryDelay, geminiFailure, generateLine } from "./gemini.js";

export type CommentaryEvent = {
  type: "commentary"; matchId: string; ballSeq: number; text: string;
};
const listeners = new Set<(event: CommentaryEvent) => void>();

export function onCommentarySaved(listener: (event: CommentaryEvent) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// The prompt only uses the outcome fields below. Never reuse chat or user content.
const lines = new Map<string, string>();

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
  const input = { outcome, batRuns, wides, noBalls, byes, legByes, dismissal, totalRuns };
  const key = JSON.stringify([ball.matchId, input]);
  const cached = lines.get(key);
  if (cached) return cached;
  const line = await generateLine(
    "Write one short natural English cricket commentary sentence, starting with the exact outcome provided. " +
    "Use only this ball. No names, other numbers, match context, shot details, locations or predictions. Maximum 140 characters.",
    input,
    undefined,
    "commentary",
  );
  // If the model changes the result or adds figures, keep only the verified outcome.
  const suffix = line.slice(outcome.length);
  if (!line.startsWith(outcome) || line.length > 140 || /[<>\d]|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|hundred)\b/i.test(suffix)) {
    return outcome;
  }
  if (lines.size >= 128) lines.delete(lines.keys().next().value!);
  lines.set(key, line);
  return line;
}

// availableAt is the retry deadline or lease expiry. attempts fences stale workers.
export async function processCommentary(matchId?: string, includeBacklog = true) {
  const db = getPrisma();
  const now = new Date();
  const due = { status: { not: "COMPLETED" as const }, availableAt: { lte: now } };
  const scope = matchId ? { ball: { matchId } } : {};
  // New deliveries must not sit behind thousands of old retries after an outage.
  const jobs = await db.commentary.findMany({
    where: { ...scope, status: "PENDING", availableAt: { gte: new Date(now.getTime() - 30_000), lte: now } },
    orderBy: [{ availableAt: "desc" }, { id: "desc" }], take: 2, include: { ball: true },
  });
  if (includeBacklog) {
    const oldest = await db.commentary.findFirst({
      where: { ...scope, ...due, id: { notIn: jobs.map(job => job.id) } },
      orderBy: [{ availableAt: "asc" }, { id: "asc" }], include: { ball: true },
    });
    if (oldest) jobs.push(oldest);
  }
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
    } catch (error) {
      const delay = Math.min(3600, 5 * 2 ** Math.min(attempts, 10));
      await db.commentary.updateMany({
        where, data: { status: "FAILED", availableAt: new Date(Date.now() + delay * 1000) },
      });
      console.warn("Commentary deferred", ball.matchId, ball.seq, geminiFailure(error));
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
  let nextBacklog = Date.now() + 10_000;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  async function tick() {
    try {
      if (!commentaryDelay()) {
        const backlog = Date.now() >= nextBacklog;
        await processCommentary(undefined, backlog);
        if (backlog) nextBacklog = Date.now() + 10_000;
      }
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
