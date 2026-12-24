import { choose } from "../ai/gemini.js";
import { env } from "../../config/env.js";
import { ApiError } from "../../errors/ApiError.js";

export type ChatModerator = (message: string) => Promise<"approved" | "rejected">;

// Limited development stand-in. Never fall back to this on provider failures.
const localModerator: ChatModerator = async message => {
  const text = message.normalize("NFKC").replace(/\p{Cf}/gu, "");
  return /\b(?:idiots?|morons?|stupid|assholes?|fuck(?:ing)?|shit|kill\s+yourself)\b/iu.test(text)
    ? "rejected" : "approved";
};

const geminiModerator: ChatModerator = message => choose(
  "Moderate cricket fan chat in any language. Reject abuse, harassment, slurs, threats and disguised abuse. Approve respectful banter.",
  { message }, ["approved", "rejected"] as const,
);

const configuredModerator = env.nodeEnv === "test" ? localModerator
  : env.geminiKey ? geminiModerator
  : env.nodeEnv === "development" ? localModerator : undefined;

export async function requireApproval(message: string, moderate: ChatModerator | undefined = configuredModerator) {
  let verdict;
  try {
    verdict = await moderate?.(message);
  } catch {
    // Provider errors may contain private request data.
    verdict = undefined;
  }
  if (verdict === "rejected") {
    throw new ApiError(422, "CHAT_MESSAGE_REJECTED", "Please keep chat respectful.");
  }
  if (verdict !== "approved") {
    throw new ApiError(503, "MODERATION_UNAVAILABLE", "Chat moderation is temporarily unavailable.");
  }
}
