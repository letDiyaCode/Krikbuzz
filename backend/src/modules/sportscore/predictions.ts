import { inningsResult, currentTarget } from "./innings.js";
import { Router } from "express";
import { z } from "zod";
import { getPrisma } from "../../database/prisma.js";
import { ApiError } from "../../errors/ApiError.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/requireRole.js";
import { classifyOverRuns, parsePredictionBucket, scorePrediction } from "../predictions/domain.js";
import type { createSportScore } from "./client.js";

type Provider = ReturnType<typeof createSportScore>;
type Details = Awaited<ReturnType<Provider["scorecard"]>>;
type Over = Details["commentary"][number]["overs"][number];

// SportScore repeats the ball number after a wide or no-ball. Count all runs.
export function verifiedTotal(row: Over) {
  let legal = 0;
  let runs = 0;
  for (const ball of row.balls) {
    const extra = ball.extra ?? "";
    if (legal === 6 || ball.ball !== legal + 1 || !Number.isSafeInteger(ball.runs) || ball.runs < 0 ||
        !["", "WD", "NB", "LB", "B"].includes(extra)) return null;
    if (extra !== "WD" && extra !== "NB") legal++;
    runs += ball.runs;
  }
  return legal === 6 && runs === row.runs ? runs : null;
}

export function predictionTarget(data: Details, now = Date.now()) {
  const { game, commentary, updated } = data;
  const age = now - Date.parse(updated ?? "");
  const side = game.label?.match(/\((home|away)\)/i)?.[1].toLowerCase();
  if (!side || game.status !== "live" || game.result || !Number.isFinite(age) || age < -5000 || age > 90000) return null;
  const team = game.teams[side === "home" ? 0 : 1];
  const score = team.innings?.at(-1);
  const row = commentary.at(-1);
  const last = row?.overs.at(-1);
  if (!row || !last || row.team !== team.name || score?.super_over || score?.wickets == null ||
      score.wickets >= 10 || !/^\d+(\.[0-5])?$/.test(String(score.overs))) return null;
  const [whole, part = 0] = String(score.overs).split(".").map(Number);
  if (last.over !== whole + Number(part > 0) || row.overs.some((o, i) => o.over !== i + 1) ||
      row.overs.reduce((n, o) => n + o.runs, 0) !== score.runs) return null;
  const competition = game.competition;
  const cap = /\b(T20I?|Big Bash League|Super Smash|Indian Premier League|IPL|Afghanistan Premier League|SA20|ILT20)\b/i.test(competition)
    ? 20 : /\b(ODI|One Day International|Vijay Hazare Trophy)\b/i.test(competition) ? 50 : Infinity;
  if (last.over >= cap) return null;
  return { innings: row.inning, over: last.over + 1, team: team.name };
}

const submission = z.strictObject({ innings: z.int().positive(), over: z.int().positive(), bucket: z.string() });

async function settle(fixtureId: string, data: Details) {
  const db = getPrisma();
  const pending = await db.sportScorePrediction.findMany({ where: { fixtureId, points: null },
    select: { innings: true, over: true, team: true, bucket: true },
    distinct: ["innings", "over", "team", "bucket"] });
  const writes = [];
  const innings = await db.inningsPick.findMany({ where: { fixtureId, points: null } });
  for (const pick of innings) {
    const result = inningsResult(data.game, pick);
    if (result) writes.push(db.inningsPick.updateMany({ where: { fixtureId, team: pick.team,
      innings: pick.innings, userId: pick.userId, points: null }, data: result }));
  }
  for (const pick of pending) {
    const row = data.commentary.find(i => i.inning === pick.innings && i.team === pick.team);
    const over = row?.overs.find(o => o.over === pick.over);
    if (!over) continue;
    const total = verifiedTotal(over);
    if (total === null) continue;
    const points = scorePrediction(parsePredictionBucket(pick.bucket), classifyOverRuns(total));
    writes.push(db.sportScorePrediction.updateMany({ where: { fixtureId, ...pick, points: null }, data: { points } }));
  }
  if (writes.length) await db.$transaction(writes);
}

export function predictionRoutes(provider: Provider) {
  const router = Router();
  router.post("/:id/innings-picks", authenticate, requireRole("FAN"), async (req, res) => {
    const fixtureId = String(req.params.id);
    const body = z.strictObject({ team: z.string(), innings: z.int().positive(),
      baseline: z.int().nonnegative(), choice: z.int().min(0).max(2) }).safeParse(req.body);
    if (!body.success) throw new ApiError(400, "INVALID_PICK", "Choose a final score range.");
    const target = currentTarget(await provider.scorecard(fixtureId));
    if (!target || target.team !== body.data.team || target.innings !== body.data.innings ||
        target.baseline !== body.data.baseline) {
      throw new ApiError(409, "PREDICTION_CLOSED", "Score changed or out of date. Wait for the next update.");
    }
    const result = await getPrisma().inningsPick.createMany({ data: [{ fixtureId, userId: req.auth!.userId,
      ...target, choice: body.data.choice }], skipDuplicates: true });
    if (!result.count) throw new ApiError(409, "ALREADY_PICKED", "You already predicted this innings.");
    res.status(201).json(body.data);
  });

  router.get("/:id/my-picks", authenticate, async (req, res) => {
    const fixtureId = String(req.params.id);
    const where = { fixtureId, userId: req.auth!.userId };
    const db = getPrisma();
    const read = () => Promise.all([
      db.inningsPick.findMany({ where, orderBy: { createdAt: "desc" },
        select: { team: true, innings: true, baseline: true, choice: true, points: true, finalRuns: true } }),
      db.sportScorePrediction.findMany({ where, orderBy: { createdAt: "desc" },
        select: { team: true, innings: true, over: true, bucket: true, points: true } }),
    ]);
    let [innings, overs] = await read();
    if ([...innings, ...overs].some(p => p.points === null)) {
      const data = await provider.scorecard(fixtureId).catch(() => null);
      if (data) {
        await settle(fixtureId, data);
        [innings, overs] = await read();
      }
    }
    res.set("Cache-Control", "no-store").json({ innings, overs });
  });

  router.post("/:id/predictions", authenticate, requireRole("FAN"), async (req, res) => {
    const fixtureId = String(req.params.id);
    const body = submission.safeParse(req.body);
    if (!body.success) throw new ApiError(400, "INVALID_PREDICTION", "Provide an innings, over and run range.");
    const bucket = parsePredictionBucket(body.data.bucket);
    const target = predictionTarget(await provider.scorecard(fixtureId));
    if (!target || target.over !== body.data.over || target.innings !== body.data.innings) {
      throw new ApiError(409, "PREDICTION_CLOSED", "This prediction window has closed.");
    }
    const result = await getPrisma().sportScorePrediction.createMany({
      data: [{ fixtureId, ...target, userId: req.auth!.userId, bucket }], skipDuplicates: true,
    });
    if (!result.count) throw new ApiError(409, "ALREADY_PICKED", "You already predicted this over.");
    res.status(201).json({ ...target, bucket });
  });

  router.get("/:id/leaderboard", async (req, res) => {
    const fixtureId = req.params.id;
    const db = getPrisma();
    const hasPending = async () => {
      const where = { fixtureId, points: null };
      return !!(await db.sportScorePrediction.findFirst({ where }) || await db.inningsPick.findFirst({ where }));
    };
    let waiting = await hasPending();
    if (waiting) {
      const data = await provider.scorecard(fixtureId).catch(() => null);
      if (data) await settle(fixtureId, data);
      waiting = await hasPending();
    }
    const where = { fixtureId, points: { not: null } };
    const sums = new Map<string, number>();
    const groups = await Promise.all([
      db.sportScorePrediction.groupBy({ by: ["userId"], where, _sum: { points: true } }),
      db.inningsPick.groupBy({ by: ["userId"], where, _sum: { points: true } }),
    ]);
    for (const row of groups.flat()) sums.set(row.userId, (sums.get(row.userId) ?? 0) + (row._sum.points ?? 0));
    const totals = [...sums].map(([userId, points]) => ({ userId, points }))
      .sort((a,b) => b.points - a.points || a.userId.localeCompare(b.userId));
    const users = await db.user.findMany({ where: { id: { in: totals.map(row => row.userId) } },
      select: { id: true, name: true } });
    const names = new Map(users.map(user => [user.id, user.name]));
    res.set("Cache-Control", "no-store").json({ waiting, leaderboard: totals.map(({ userId, points }, index) => ({
      rank: index + 1, userId, name: names.get(userId), points,
    })) });
  });
  return router;
}
