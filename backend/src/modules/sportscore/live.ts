import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { getPrisma } from "../../database/prisma.js";
import { ApiError } from "../../errors/ApiError.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/requireRole.js";
import { choose } from "../ai/gemini.js";
import { parseChatMessage } from "../chat/domain.js";
import { requireApproval } from "../chat/moderation.js";
import { ChatRateLimitError, chatRateLimiter } from "../chat/rateLimiter.js";
import type { createSportScore } from "./client.js";

type Provider = ReturnType<typeof createSportScore>;
type Message = { id: string; matchId: string; userId: string; name: string; message: string; createdAt: string };

export async function answerLiveQuestion(data: Awaited<ReturnType<Provider["scorecard"]>>, question: string) {
  const { game, innings } = data;
  const facts = [game.teams.map(t => t.name + " " + (t.score || "score unavailable")).join(", ")];
  const batters = innings.flatMap(row => row.batting ?? []).filter(b => b.runs != null)
    .sort((a, b) => b.runs! - a.runs!);
  if (batters.length) facts.push("Highest individual innings: " + batters[0].name + ", " + batters[0].runs + " runs.");
  const wickets: string[] = [];
  const rates: string[] = [];
  for (const team of game.teams) {
    team.innings?.forEach((row, index) => {
      const name = team.name + " innings " + (index + 1);
      if (row.wickets != null) wickets.push(name + " — " + row.wickets + " wickets");
      if (row.runs == null || !/^\d+(\.[0-5])?$/.test(String(row.overs))) return;
      const [overs, balls = 0] = String(row.overs).split(".").map(Number);
      const count = overs * 6 + balls;
      if (count) rates.push(name + " — " + (6 * row.runs / count).toFixed(2) + " runs per over");
    });
  }
  if (wickets.length) facts.push(wickets.join(", "));
  if (rates.length) facts.push(rates.join(", "));
  const unavailable = "That information is unavailable for this match.";
  const fallback = /top scorer|highest/i.test(question) ? facts.find(s => s.startsWith("Highest"))
    : /run rate/i.test(question) ? rates.join(", ") : /wicket/i.test(question) ? wickets.join(", ")
    : /score|runs/i.test(question) ? facts[0] : undefined;
  return choose("Answer the cricket question by selecting a verified answer. Choose unavailable if unsupported.",
    { question, facts }, [...facts, unavailable]).catch(() => fallback || unavailable);
}

export function liveRoutes(provider: Provider) {
  const router = Router();
  // Temporary rooms are independent of the simulator's Match and ChatMessage tables.
  const rooms = new Map<string, Message[]>();
  async function check(id: string) {
    const board = await provider.discover();
    if (!board.matches.some(game => game.id === id && game.status === "live")) {
      throw new ApiError(409, "NOT_LIVE", "This match is not in active play.");
    }
  }
  router.get("/:id/chat", async (req, res) => {
    await check(req.params.id);
    res.set("Cache-Control", "no-store").json({ messages: rooms.get(req.params.id) ?? [] });
  });
  router.post("/:id/chat", authenticate, requireRole("FAN"), async (req, res) => {
    const matchId = String(req.params.id);
    const userId = req.auth!.userId;
    const message = parseChatMessage(req.body?.message);
    await check(matchId);
    try {
      chatRateLimiter.consume(userId);
    } catch (error) {
      if (error instanceof ChatRateLimitError) res.set("Retry-After", String(error.retryAfterSeconds));
      throw error;
    }
    await requireApproval(message);
    const { name } = await getPrisma().user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } });
    const saved = { id: randomUUID(), matchId, userId, name, message, createdAt: new Date().toISOString() };
    rooms.set(matchId, [...(rooms.get(matchId) ?? []), saved].slice(-50));
    if (rooms.size > 128) rooms.delete(rooms.keys().next().value!);
    res.status(201).json(saved);
  });
  router.post("/:id/ask", authenticate, requireRole("FAN"), async (req, res) => {
    const input = z.string().trim().min(1).max(500).safeParse(req.body?.question);
    if (!input.success) throw new ApiError(400, "INVALID_QUESTION", "Provide a question of 1–500 characters.");
    const id = String(req.params.id);
    await check(id);
    const data = await provider.scorecard(id);
    if (data.game.status !== "live") throw new ApiError(409, "NOT_LIVE", "This match is not in active play.");
    res.json({ answer: await answerLiveQuestion(data, input.data) });
  });
  return router;
}
