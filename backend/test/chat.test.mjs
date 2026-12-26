import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "../dist/errors/ApiError.js";
import { MAX_CHAT_MESSAGE_LENGTH, parseChatMessage } from "../dist/modules/chat/domain.js";
import { ChatRateLimiter, ChatRateLimitError } from "../dist/modules/chat/rateLimiter.js";

const invalid = code => error =>
  error instanceof ApiError && error.status === 400 && error.code === code;

test("preserves valid messages", () => {
  assert.equal(parseChatMessage("Great shot!"), "Great shot!");
});

test("trims surrounding whitespace and preserves internal spacing", () => {
  assert.equal(parseChatMessage("  Great  shot!\n"), "Great  shot!");
});

for (const [label, value] of [
  ["empty", ""], ["whitespace-only", "\t \n"], ["missing", undefined],
  ["null", null], ["numeric", 5], ["object", {}], ["array", ["hello"]], ["boolean", false],
]) {
  test(`rejects ${label} messages`, () => {
    assert.throws(() => parseChatMessage(value), invalid("INVALID_CHAT_MESSAGE"));
  });
}

const full = "🏏".repeat(MAX_CHAT_MESSAGE_LENGTH);
test("accepts exactly 500 Unicode code points after trimming", () => {
  assert.equal(MAX_CHAT_MESSAGE_LENGTH, 500);
  assert.equal(parseChatMessage(`  ${full}  `), full);
});

test("rejects oversized messages without truncation", () => {
  assert.throws(() => parseChatMessage(full + "!"), invalid("CHAT_MESSAGE_TOO_LONG"));
});

function fill(limiter, user = "a") {
  for (let i = 0; i < 5; i++) limiter.consume(user);
}

test("first through fifth attempts succeed, sixth fails, other users remain independent", () => {
  const limiter = new ChatRateLimiter(() => 0);
  fill(limiter);
  assert.throws(() => limiter.consume("a"), {
    status: 429, code: "CHAT_RATE_LIMIT_EXCEEDED", retryAfterSeconds: 10,
  });
  fill(limiter, "b");
});

test("only elapsed attempts leave the rolling window and rejection does not extend it", () => {
  let now = 9000;
  const limiter = new ChatRateLimiter(() => now);
  limiter.consume("a");
  now = 11000;
  for (let i = 0; i < 4; i++) limiter.consume("a");
  now = 18999;
  assert.throws(() => limiter.consume("a"), { retryAfterSeconds: 1 });
  now = 19000;
  limiter.consume("a");
  assert.throws(() => limiter.consume("a"), { retryAfterSeconds: 2 });
  now = 21000;
  for (let i = 0; i < 4; i++) limiter.consume("a");
  assert.throws(() => limiter.consume("a"), ChatRateLimitError);
});

test("cleanup frees expired users at capacity without evicting active quotas", () => {
  let now = 0;
  const limiter = new ChatRateLimiter(() => now, 2);
  limiter.consume("a");
  fill(limiter, "b");
  now = 1000;
  for (let i = 0; i < 4; i++) limiter.consume("a");
  assert.throws(() => limiter.consume("c"), { status: 503, code: "CHAT_LIMITER_CAPACITY" });
  now = 10000;
  fill(limiter, "c");
  limiter.consume("a");
  assert.throws(() => limiter.consume("a"), ChatRateLimitError);
  now = 20000;
  fill(limiter);
});

test("simultaneous callers cannot consume more than five slots", async () => {
  const limiter = new ChatRateLimiter(() => 0);
  const results = await Promise.allSettled(Array.from({ length: 30 }, async () => limiter.consume("a")));
  assert.equal(results.filter(result => result.status === "fulfilled").length, 5);
  assert.equal(results.filter(result => result.reason instanceof ChatRateLimitError).length, 25);
});

test("only exact quick replies can skip moderation", async () => {
  const { requireApproval } = await import("../dist/modules/chat/moderation.js");
  const reject = async () => "rejected";
  for (const reply of ["hello", "Hi", "Great shot!", "Well bowled!", "What a catch!", "👏"]) {
    await requireApproval(reply, reject);
  }
  for (const message of ["hello idiot", "Hello\u200b", "Great shot! https://example.com"]) {
    await assert.rejects(requireApproval(message, reject), { code: "CHAT_MESSAGE_REJECTED" });
  }
});
