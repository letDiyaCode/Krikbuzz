import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { GeminiRequestError, geminiFailure, generateJson, modelDelay } from "../ai/gemini.js";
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
    { message },
    responseSchema,
    env.moderationModel,
    deadline,
    "chat",
  );
  const result = await check().catch(async error => {
    if (!(error instanceof GeminiRequestError) || ![500, 502, 503, 504].includes(error.status)) throw error;
    await delay(250, undefined, { signal: deadline });
    return check();
  });
  return verdictSchema.parse(result).verdict;
};

// Only exact, pre-reviewed phrases can skip the external provider.
const quickMessages = new Set(["hello", "hi", "great shot!", "well bowled!", "what a catch!", "👏"]);

const configuredModerator = env.nodeEnv === "test" ||
  (env.nodeEnv === "development" && process.env.CHAT_MODERATION === "local") ? localModerator
  : env.geminiKey ? geminiModerator
  : env.nodeEnv === "development" ? localModerator : undefined;

export async function requireApproval(message: string, moderate: ChatModerator | undefined = configuredModerator) {
  if (quickMessages.has(message.toLowerCase())) return;
  let verdict;
  try {
    verdict = await moderate?.(message);
  } catch (error) {
    console.error("Chat moderation failed", geminiFailure(error));
    if (error instanceof GeminiRequestError && error.status === 429) {
      const seconds = Math.max(1, Math.ceil(modelDelay(env.moderationModel) / 1000));
      throw new ApiError(503, "MODERATION_UNAVAILABLE",
        `Message not sent. Chat moderation is rate limited. Try again in ${seconds} seconds.`);
    }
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
