import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { GeminiRequestError, generateJson } from "../ai/gemini.js";
import { env } from "../../config/env.js";
import { ApiError } from "../../errors/ApiError.js";

export type ChatModerator = (message: string) => Promise<"approved" | "rejected">;

// Limited development stand-in. Never fall back to this on provider failures.
const localModerator: ChatModerator = async message => {
  const text = message.normalize("NFKC").replace(/\p{Cf}/gu, "");
  return /\b(?:idiots?|morons?|stupid|assholes?|fuck(?:ing)?|shit|kill\s+yourself)\b/iu.test(text)
    ? "rejected" : "approved";
};

const verdictSchema = z.strictObject({ verdict: z.enum(["approved", "rejected"]) });
const responseSchema = {
  type: "OBJECT",
  required: ["verdict"],
  properties: { verdict: { type: "STRING", enum: verdictSchema.shape.verdict.options } },
};

const geminiModerator: ChatModerator = async message => {
  // Both attempts share the deadline. Only the provider call can repeat, never the database write.
  const deadline = AbortSignal.timeout(8000);
  const check = () => generateJson(
    "Moderate cricket fan chat in any language. Reject abuse, harassment, slurs, threats and disguised abuse. " +
    "Approve harmless greetings and respectful banter. Return exactly one verdict.",
    { message }, responseSchema, env.moderationModel, deadline,
  );
  const result = await check().catch(async error => {
    if (!(error instanceof GeminiRequestError) || ![500, 502, 503, 504].includes(error.status)) throw error;
    await delay(250, undefined, { signal: deadline });
    return check();
  });
  return verdictSchema.parse(result).verdict;
};

const configuredModerator = env.nodeEnv === "test" ? localModerator
  : env.geminiKey ? geminiModerator
  : env.nodeEnv === "development" ? localModerator : undefined;

export async function requireApproval(message: string, moderate: ChatModerator | undefined = configuredModerator) {
  let verdict;
  try {
    verdict = await moderate?.(message);
  } catch (error) {
    // Never log provider bodies, credentials, user IDs or fan messages.
    const reason = error instanceof GeminiRequestError ? `HTTP ${error.status}`
      : error instanceof DOMException && error.name === "TimeoutError" ? "timeout"
      : error instanceof TypeError ? "network"
      : error instanceof Error && error.message === "Gemini unavailable" ? "capacity"
      : "invalid or blocked response";
    console.error("Chat moderation failed", reason);
    verdict = undefined;
  }
  if (verdict === "rejected") {
    throw new ApiError(422, "CHAT_MESSAGE_REJECTED", "Please keep chat respectful.");
  }
  if (verdict !== "approved") {
    if (!moderate) console.error("Chat moderation failed: missing GEMINI_API_KEY");
    throw new ApiError(503, "MODERATION_UNAVAILABLE", "Message not sent. Moderation is unavailable. Please retry shortly.");
  }
}
