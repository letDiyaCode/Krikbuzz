import { env } from "../../config/env.js";
import { getPrisma } from "../../database/prisma.js";
import type { Ball, Innings } from "../../generated/prisma/client.js";
import { geminiFailure, generateJson } from "./gemini.js";

const categories = ["batting", "partnership", "bowling"] as const;
const runs = (n: number) => `${n} run${n === 1 ? "" : "s"}`;
const wickets = (n: number) => `${n} wicket${n === 1 ? "" : "s"}`;

function descriptions(innings: Innings & { balls: Ball[] }) {
  if (innings.status !== "COMPLETED" || !innings.balls.length) return;
  const batting = new Map<string, number>();
  const bowling = new Map<string, { wickets: number; conceded: number; dots: number }>();
  let total = 0, outs = 0, legal = 0, stand = 0;
  let best = { pair: "", runs: -1 };
  let expected = innings.balls[0].seq;
  for (const ball of innings.balls) {
    if (ball.seq !== expected++) return;
    total += ball.totalRuns;
    legal += Number(ball.legal);
    batting.set(ball.strikerId, (batting.get(ball.strikerId) ?? 0) + ball.batRuns);
    const figures = bowling.get(ball.bowlerId) ?? { wickets: 0, conceded: 0, dots: 0 };
    figures.conceded += ball.totalRuns - ball.byes - ball.legByes;
    if (ball.legal && !ball.totalRuns) figures.dots++;
    bowling.set(ball.bowlerId, figures);
    // Partnerships include extras and completed runs on the wicket ball.
    stand += ball.totalRuns;
    if (stand > best.runs) best = { pair: `${ball.strikerId} and ${ball.nonStrikerId}`, runs: stand };
    if (ball.dismissal) {
      outs++;
      if (["BOWLED", "CAUGHT", "LBW", "STUMPED", "HIT_WICKET"].includes(ball.dismissal)) figures.wickets++;
      stand = 0;
    }
  }
  if (total !== innings.runs || outs !== innings.wickets || legal !== innings.legalBalls) return;

  const [batter, score] = [...batting].sort((a, b) => b[1] - a[1])[0];
  const [bowler, spell] = [...bowling].sort((a, b) =>
    b[1].wickets - a[1].wickets || b[1].dots - a[1].dots || a[1].conceded - b[1].conceded)[0];
  return {
    batting: score ? [
      `${batter} scored ${runs(score)}, the highest individual score of the innings.`,
      `The highest score came from ${batter} with ${runs(score)}.`,
    ] : [`No runs came off the bat in ${innings.battingTeamId}’s ${total}/${outs}.`, "No batter scored a run."],
    partnership: [
      `${best.pair} put on ${runs(best.runs)}, the largest stand of the innings.`,
      `The biggest partnership was worth ${runs(best.runs)} between ${best.pair}.`,
    ],
    bowling: [
      `${bowler} took ${wickets(spell.wickets)} for ${runs(spell.conceded)}.`,
      `${bowler} bowled ${spell.dots} dot ${spell.dots === 1 ? "ball" : "balls"} and took ${wickets(spell.wickets)}.`,
    ],
  };
}

type Choices = NonNullable<ReturnType<typeof descriptions>>;

async function compose(choices: Choices) {
  const properties = Object.fromEntries(categories.map(key => [key, { type: "STRING", enum: choices[key] }]));
  const result = await generateJson(
    "Compose a concise cricket recap. Pick one verified sentence per category for a varied, informative three-line summary.",
    choices,
    { type: "OBJECT", properties, required: categories },
    undefined,
    undefined,
    "highlights",
  );
  if (!result || typeof result !== "object") throw new Error("Invalid summary");
  return categories.map(category => {
    const text = choices[category].find(line => line === (result as Record<string, unknown>)[category]);
    if (!text) throw new Error("Unverified highlight");
    return { category, text };
  });
}

export async function processSummary(matchId?: string) {
  const db = getPrisma();
  const due = { availableAt: { lte: new Date() } };
  const job = await db.inningsSummary.findFirst({
    where: { ...due, ...(matchId && { innings: { matchId } }) },
    orderBy: [{ availableAt: "asc" }, { inningsId: "asc" }],
  });
  if (!job) return;
  const { inningsId, attempts } = job;
  // Claim before loading deliveries. A crashed worker's lease expires, and stale results cannot overwrite a retry.
  const claim = await db.inningsSummary.updateMany({
    where: { ...due, inningsId, attempts },
    data: { attempts: { increment: 1 }, availableAt: new Date(Date.now() + 30_000) },
  });
  if (!claim.count) return;
  const where = { inningsId, attempts: attempts + 1 };
  const innings = await db.innings.findUniqueOrThrow({
    where: { id: inningsId }, include: { balls: { orderBy: { seq: "asc" } } },
  });
  const choices = descriptions(innings);
  if (!choices) {
    console.error("Incomplete innings data for summary", inningsId);
    await db.inningsSummary.updateMany({ where, data: { availableAt: null } });
    return;
  }

  let highlights;
  if (env.geminiKey) {
    try {
      highlights = await compose(choices);
    } catch (error) {
      console.warn("Gemini summary failed", inningsId, attempts + 1, geminiFailure(error));
      if (attempts < 2) {
        await db.inningsSummary.updateMany({
          where, data: { availableAt: new Date(Date.now() + 5000 * 2 ** attempts) },
        });
        return;
      }
    }
  }
  await db.inningsSummary.updateMany({
    where, data: {
      highlights: highlights ?? categories.map(category => ({ category, text: choices[category][0] })),
      source: highlights ? "gemini" : "scorecard", availableAt: null,
    },
  });
}

export function startSummaryWorker() {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  async function tick() {
    try {
      await processSummary();
    } catch {
      console.error("Innings summary polling failed");
    }
    if (!stopped) timer = setTimeout(() => { running = tick(); }, 2000);
  }
  let running = tick();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}
