import { Router } from "express";
import { z } from "zod";
import { ApiError } from "../../errors/ApiError.js";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/requireRole.js";
import { parseChatMessage } from "./domain.js";
import { ChatRateLimitError } from "./rateLimiter.js";
import { chatHistory, postChatMessage } from "./service.js";

export const chatRouter = Router();
const submission = z.strictObject({ message: z.unknown() });

function matchId(id: unknown) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new ApiError(400, "INVALID_MATCH_ID", "Invalid match identifier.");
  }
  return id;
}

chatRouter.post("/:id/chat", authenticate, requireRole("FAN"), async (req, res) => {
  const id = matchId(req.params.id);
  const input = submission.safeParse(req.body);
  if (!input.success) throw new ApiError(400, "INVALID_CHAT_MESSAGE", "Provide only a message.");
  const message = parseChatMessage(input.data.message);
  if (message.includes("\0") || /[\uD800-\uDFFF]/u.test(message)) {
    throw new ApiError(400, "INVALID_CHAT_MESSAGE", "Provide valid text without null characters.");
  }
  try {
    res.status(201).json(await postChatMessage(id, req.auth!.userId, message));
  } catch (error) {
    if (error instanceof ChatRateLimitError) res.set("Retry-After", String(error.retryAfterSeconds));
    throw error;
  }
});

chatRouter.get("/:id/chat", async (req, res) => {
  const messages = await chatHistory(matchId(req.params.id));
  res.set("Cache-Control", "no-store").json({ messages });
});
