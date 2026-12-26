import { readBallHistory } from "../../engine/history.js";
import { getPrisma } from "../../database/prisma.js";
import { answerQuestion } from "../ai/questions.js";
import { Router } from "express";
import { z } from "zod";
import { persistDelivery } from "../../engine/persistence.js";
import { toBallEvent } from "../../engine/ballEvents.js";
import { ApiError } from "../../errors/ApiError.js";
import { Prisma } from "../../generated/prisma/client.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/requireRole.js";
import { getLeaderboard } from "../leaderboard/rankings.js";
import { submitPrediction } from "../predictions/submission.js";

export const matchRouter = Router();

const createMatchBody = z.strictObject({
  title: z.string().trim().min(1).max(100).regex(/^[^\x00-\x1f\x7f]+$/),
  homeTeamId: z.string().trim().min(1).max(100).regex(/^[^\x00-\x1f\x7f]+$/),
  awayTeamId: z.string().trim().min(1).max(100).regex(/^[^\x00-\x1f\x7f]+$/),
  oversLimit: z.number().int().min(1).max(50),
}).refine(value => value.homeTeamId.toLowerCase() !== value.awayTeamId.toLowerCase(), {
  path: ["awayTeamId"],
});

matchRouter.get("/admin", authenticate, requireRole("ADMIN"), async (_req, res) => {
  const matches = await getPrisma().match.findMany({
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    select: {
      id: true, title: true, status: true, homeTeamId: true, awayTeamId: true,
      oversLimit: true, archivedAt: true, createdAt: true,
    },
  });
  res.set("Cache-Control", "no-store").json({ matches });
});

matchRouter.post("/", authenticate, requireRole("ADMIN"), async (req, res) => {
  const input = createMatchBody.safeParse(req.body);
  if (!input.success) {
    throw new ApiError(400, "INVALID_MATCH", "Provide a title, two different teams, and an overs limit from 1 to 50.");
  }
  const { title, homeTeamId, awayTeamId, oversLimit } = input.data;
  const match = await getPrisma().match.create({
    data: {
      title, homeTeamId, awayTeamId, oversLimit, status: "LIVE",
      innings: {
        create: {
          number: 1, battingTeamId: homeTeamId, bowlingTeamId: awayTeamId,
          status: "IN_PROGRESS",
        },
      },
    },
    select: {
      id: true, title: true, status: true, homeTeamId: true, awayTeamId: true,
      oversLimit: true, archivedAt: true, createdAt: true,
    },
  });
  res.set("Cache-Control", "no-store").status(201).json({ match });
});

matchRouter.get("/", async (_req, res) => {
  // Read the cursor and both innings from one snapshot, including at cycle rollover.
  const matches = await getPrisma().$transaction(async tx => {
    const rows = await tx.match.findMany({
      where: { archivedAt: null },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      select: {
        id: true, title: true, status: true, homeTeamId: true, awayTeamId: true,
        oversLimit: true, currentCycle: true, currentInnings: true, lastSeq: true,
      },
    });
    if (!rows.length) return [];
    const scores = await tx.innings.findMany({
      where: { OR: rows.map(row => ({ matchId: row.id, cycle: row.currentCycle })) },
      orderBy: { number: "asc" },
      select: {
        matchId: true, number: true, battingTeamId: true, runs: true, wickets: true, legalBalls: true,
      },
    });
    const byMatch = new Map<string, typeof scores>();
    for (const score of scores) {
      const innings = byMatch.get(score.matchId) ?? [];
      innings.push(score);
      byMatch.set(score.matchId, innings);
    }
    return rows.map(row => ({ ...row, innings: byMatch.get(row.id) ?? [] }));
  }, { isolationLevel: "RepeatableRead" });
  res.set("Cache-Control", "no-store").json({ matches });
});

matchRouter.delete("/:id", authenticate, requireRole("ADMIN"), async (req, res) => {
  const id = req.params.id;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new ApiError(400, "INVALID_MATCH_ID", "Invalid match identifier.");
  }
  const result = await getPrisma().match.updateMany({
    where: { id, archivedAt: null },
    data: { archivedAt: new Date() },
  });
  if (!result.count) throw new ApiError(404, "MATCH_NOT_FOUND", "Match not found.");
  const match = await getPrisma().match.findUniqueOrThrow({
    where: { id }, select: { id: true, archivedAt: true },
  });
  res.set("Cache-Control", "no-store").json({ match });
});

matchRouter.get("/:id/summaries", async (req, res) => {
  const match = await getPrisma().match.findUnique({
    where: { id: req.params.id },
    select: { innings: {
      where: { status: "COMPLETED", summary: { isNot: null } },
      orderBy: [{ cycle: "desc" }, { number: "desc" }], take: 2,
      select: { cycle: true, number: true, battingTeamId: true, runs: true, wickets: true,
        summary: { select: { availableAt: true, source: true, highlights: true } } },
    } },
  });
  if (!match) throw new ApiError(404, "MATCH_NOT_FOUND", "Match not found.");
  const summaries = match.innings.map(({ summary, ...score }) => ({
    ...score, status: summary?.availableAt ? "pending" : summary?.highlights ? "ready" : "unavailable",
    source: summary?.source, highlights: summary?.highlights ?? [],
  }));
  res.set("Cache-Control", "no-store").json({ summaries });
});

matchRouter.post("/:id/simulate", authenticate, requireRole("ADMIN"), async (req, res) => {
  if (typeof req.params.id !== "string" || !z.strictObject({}).optional().safeParse(req.body).success) {
    throw new ApiError(400, "INVALID_SIMULATION", "Simulation takes no input fields.");
  }

  try {
    res.json(toBallEvent(await persistDelivery(req.params.id)));
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      throw new ApiError(404, "MATCH_NOT_FOUND", "Match not found.");
    }
    throw error;
  }
});

matchRouter.post("/:id/predictions", authenticate, requireRole("FAN"), async (req, res) => {
  if (typeof req.params.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(req.params.id)) {
    throw new ApiError(400, "INVALID_MATCH_ID", "Invalid match identifier.");
  }
  const prediction = await submitPrediction(req.params.id, req.auth!.userId, req.body);
  res.status(201).json({ prediction });
});

matchRouter.get("/:id/leaderboard", async (req, res) => {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(req.params.id)) {
    throw new ApiError(400, "INVALID_MATCH_ID", "Invalid match identifier.");
  }
  const leaderboard = await getLeaderboard(req.params.id);
  res.set("Cache-Control", "no-store").json({ leaderboard });
});

const askBody = z.strictObject({ question: z.string().trim().min(1).max(500) });

matchRouter.post("/:id/ask", authenticate, requireRole("FAN"), async (req, res) => {
  const id = req.params.id;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new ApiError(400, "INVALID_MATCH_ID", "Invalid match identifier.");
  }
  const body = askBody.safeParse(req.body);
  if (!body.success) throw new ApiError(400, "INVALID_QUESTION", "Provide a question of 1–500 characters.");
  res.json({ answer: await answerQuestion(id, body.data.question) });
});

matchRouter.get("/:id/balls", async (req, res) => {
  const { id } = req.params;
  const raw = req.query.since ?? "0";
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new ApiError(400, "INVALID_MATCH_ID", "Invalid match identifier.");
  }
  if (typeof raw !== "string" || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    throw new ApiError(400, "INVALID_CURSOR", "Provide a nonnegative integer sequence.");
  }
  const match = await getPrisma().match.findUnique({ where: { id }, select: { lastSeq: true } });
  if (!match) throw new ApiError(404, "MATCH_NOT_FOUND", "Match not found.");
  // Bound this read at the committed cursor even if more deliveries arrive during replay.
  const balls = [];
  for await (const ball of readBallHistory(id, Number(raw), match.lastSeq)) balls.push(ball);
  res.set("Cache-Control", "no-store").json({ balls });
});

matchRouter.get("/:id/balls/:seq", async (req, res) => {
  const { id, seq } = req.params;
  const number = Number(seq);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || !/^[1-9]\d*$/.test(seq) || !Number.isSafeInteger(number)) {
    throw new ApiError(400, "INVALID_BALL", "Provide a match ID and a positive ball sequence.");
  }
  const ball = await getPrisma().ball.findUnique({
    where: { matchId_seq: { matchId: id, seq: number } }, select: { id: true },
  });
  if (!ball) throw new ApiError(404, "BALL_NOT_FOUND", "Ball not found.");
  for await (const event of readBallHistory(id, number - 1, number)) {
    res.set("Cache-Control", "no-store").json(event);
  }
});
