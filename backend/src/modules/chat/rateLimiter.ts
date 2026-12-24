import { ApiError } from "../../errors/ApiError.js";

const WINDOW_MS = 10_000;
const LIMIT = 5;

export class ChatRateLimitError extends ApiError {
  constructor(readonly retryAfterSeconds: number) {
    super(429, "CHAT_RATE_LIMIT_EXCEEDED", "You can send up to 5 chat messages every 10 seconds.");
  }
}

export class ChatRateLimiter {
  private readonly attempts = new Map<string, number[]>();

  constructor(
    private readonly now = () => performance.now(),
    private readonly maxUsers = 50_000,
  ) {}

  // Keep users ordered by last accepted attempt so cleanup only scans expired users.
  private expire(cutoff: number) {
    for (const [id, times] of this.attempts) {
      if (times[times.length - 1] > cutoff) break;
      this.attempts.delete(id);
    }
  }

  // Check and record synchronously before any asynchronous moderation work.
  consume(userId: string): void {
    const now = this.now();
    const cutoff = now - WINDOW_MS;
    this.expire(cutoff);
    const times = this.attempts.get(userId) ?? [];
    while (times.length && times[0] <= cutoff) times.shift();
    if (times.length >= LIMIT) {
      throw new ChatRateLimitError(Math.ceil((times[0] - cutoff) / 1000));
    }
    if (!times.length && this.attempts.size >= this.maxUsers) {
      // Never evict a live user's quota to admit a new user.
      throw new ApiError(503, "CHAT_LIMITER_CAPACITY", "Chat is busy. Please try again shortly.");
    }
    times.push(now);
    this.attempts.delete(userId);
    this.attempts.set(userId, times);
  }
}

export const chatRateLimiter = new ChatRateLimiter();
