import { getPrisma } from "../../database/prisma.js";
import { ApiError } from "../../errors/ApiError.js";
import type { ChatEntry } from "./domain.js";
import { requireApproval } from "./moderation.js";
import { chatRateLimiter } from "./rateLimiter.js";

const fields = {
  id: true, matchId: true, userId: true, message: true, createdAt: true,
  user: { select: { name: true } },
} as const;

function chatEvent({ user, ...entry }: ChatEntry & { user: { name: string } }) {
  return { type: "chat" as const, ...entry, name: user.name, createdAt: entry.createdAt.toISOString() };
}

async function storage<T>(operation: () => Promise<T>) {
  try {
    return await operation();
  } catch (error) {
    console.error("Chat storage failed", error instanceof Error ? error.name : typeof error);
    throw new ApiError(503, "CHAT_STORAGE_UNAVAILABLE", "Chat storage is temporarily unavailable.");
  }
}

async function requireMatch(matchId: string) {
  const match = await storage(() => getPrisma().match.findUnique({
    where: { id: matchId }, select: { id: true },
  }));
  if (!match) throw new ApiError(404, "MATCH_NOT_FOUND", "Match not found.");
}

export async function postChatMessage(matchId: string, userId: string, message: string) {
  await requireMatch(matchId);
  chatRateLimiter.consume(userId);
  await requireApproval(message);
  const saved = await storage(() => getPrisma().chatMessage.create({
    data: { matchId, userId, message, moderationStatus: "APPROVED" },
    select: fields,
  }));
  return chatEvent(saved);
}

export async function chatHistory(matchId: string) {
  await requireMatch(matchId);
  const rows = await storage(() => getPrisma().chatMessage.findMany({
    where: { matchId, moderationStatus: "APPROVED" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 50, select: fields,
  }));
  return rows.reverse().map(chatEvent);
}
