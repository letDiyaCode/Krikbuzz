import { ApiError } from "../../errors/ApiError.js";
import type { ChatMessage } from "../../generated/prisma/client.js";

export type ChatEntry = Pick<ChatMessage, "id" | "matchId" | "userId" | "message" | "createdAt">;

export const MAX_CHAT_MESSAGE_LENGTH = 500;

export function parseChatMessage(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ApiError(400, "INVALID_CHAT_MESSAGE", "Provide a nonempty chat message.");
  }
  const message = value.trim();
  // Count Unicode code points so a supplementary character consumes one slot.
  if (Array.from(message).length > MAX_CHAT_MESSAGE_LENGTH) {
    throw new ApiError(400, "CHAT_MESSAGE_TOO_LONG",
      `Chat messages cannot exceed ${MAX_CHAT_MESSAGE_LENGTH} characters.`);
  }
  return message;
}
