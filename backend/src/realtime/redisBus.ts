import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { z } from "zod";
import { DismissalType } from "../generated/prisma/enums.js";
import type { BallEvent } from "../engine/ballEvents.js";
import type { ChatEvent } from "../modules/chat/service.js";
import type { CommentaryEvent } from "../modules/ai/commentary.js";

export type MatchEvent = BallEvent | ChatEvent | CommentaryEvent;
const id = z.string().min(1);
const seq = z.int().positive();
const count = z.int().nonnegative();
const date = z.iso.datetime().transform(value => new Date(value));
const envelope = z.object({
  origin: z.uuid(),
  event: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("ball"), matchId: id, seq, cycleId: z.string().regex(/^c[1-9]\d*$/),
      innings: seq, over: seq, createdAt: date, commentary: z.string().nullable(),
      scoreAfter: z.object({ runs: count, wickets: count, legalBalls: count, runRate: z.number() }),
      delivery: z.object({
        id, matchId: id, inningsId: id, seq, over: seq, deliveryInOver: seq,
        strikerId: id, nonStrikerId: id, bowlerId: id, batRuns: count, wides: count,
        noBalls: count, byes: count, legByes: count, totalRuns: count, bowlerRuns: count,
        legal: z.boolean(), dismissal: z.enum(DismissalType).nullable(), dismissedPlayerId: id.nullable(),
        crossedOnRunOut: z.boolean(), createdAt: date,
      }),
    }),
    z.object({ type: z.literal("chat"), matchId: id, id, userId: id, name: id, message: id, createdAt: z.iso.datetime() }),
    z.object({ type: z.literal("commentary"), matchId: id, ballSeq: seq, text: id }),
  ]),
});

const channel = (matchId: string) => `krikbuzz:v1:match:${matchId}`;

function connection(url: string) {
  return new Redis(url, {
    enableOfflineQueue: false, autoResubscribe: false, autoResendUnfulfilledCommands: false,
    maxRetriesPerRequest: 0, connectTimeout: 5000, commandTimeout: 5000,
    retryStrategy: attempt => Math.min(250 * 2 ** Math.min(attempt, 6), 15000),
  });
}

export class RedisBus {
  private readonly origin = randomUUID();
  private readonly channels = new Set<string>();
  private readonly publisher: Redis;
  private readonly subscriber: Redis;
  private stopped = false;

  constructor(url: string, receive: (event: MatchEvent) => void, recover: () => void, create = connection) {
    this.publisher = create(url);
    this.subscriber = create(url);
    for (const [role, client] of [["publisher", this.publisher], ["subscriber", this.subscriber]] as const) {
      client.on("error", error => console.error("Redis connection error", role, error.name));
      client.on("reconnecting", () => console.warn("Redis reconnecting", role));
      client.on("ready", () => console.info("Redis ready", role));
    }
    this.subscriber.on("ready", () => {
      if (this.stopped) return;
      for (const name of this.channels) this.change(name, true);
      recover();
    });
    this.subscriber.on("message", (name, data) => {
      if (this.stopped || !this.channels.has(name)) return;
      try {
        const { origin, event } = envelope.parse(JSON.parse(data));
        if (origin === this.origin) return;
        if (channel(event.matchId) !== name || (event.type === "ball" &&
            (event.delivery.matchId !== event.matchId || event.delivery.seq !== event.seq ||
             event.delivery.over !== event.over))) throw new Error("Mismatched event");
        receive(event);
      } catch {
        console.error("Redis match event rejected");
      }
    });
  }

  private change(name: string, subscribe: boolean) {
    const client = this.subscriber;
    if (client.status !== "ready") return;
    const command = subscribe ? client.subscribe(name) : client.unsubscribe(name);
    void command.catch(() => {
      if (this.stopped) return;
      console.error("Redis subscription change failed");
      // Rebuild from the current viewer set if a command failed on a live connection.
      if (client.status === "ready") client.disconnect(true);
    });
  }

  watch(matchId: string, active: boolean) {
    const name = channel(matchId);
    if (this.stopped || this.channels.has(name) === active) return;
    if (active) this.channels.add(name);
    else this.channels.delete(name);
    this.change(name, active);
  }

  publish(event: MatchEvent) {
    if (this.stopped) return;
    if (this.publisher.status !== "ready") {
      console.warn("Redis unavailable for publication", event.type, event.matchId);
      return;
    }
    void this.publisher.publish(channel(event.matchId), JSON.stringify({ origin: this.origin, event }))
      .catch(() => console.error("Redis publication failed", event.type, event.matchId));
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.channels.clear();
    this.subscriber.disconnect();
    this.publisher.disconnect();
  }
}
