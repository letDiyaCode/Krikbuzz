import type { CommentaryEvent } from "../modules/ai/commentary.js";
import type { ChatEvent } from "../modules/chat/service.js";
import { WebSocket } from "ws";
import { getPrisma } from "../database/prisma.js";
import type { BallEvent } from "../engine/ballEvents.js";
import { readBallHistory } from "../engine/history.js";

const MAX_PENDING = 1024;

// One writer per connection. A live notification can arrive at any await point.
export class BallStream {
  private readonly pending = new Map<number, BallEvent>();
  private readonly auxiliary: (ChatEvent | CommentaryEvent)[] = [];
  private draining = true;
  private committed = 0;
  private stopped = false;

  constructor(
    private readonly socket: WebSocket,
    private readonly matchId: string,
    private cursor: number,
  ) {}

  // Call only after registering for live notifications. The upgrade-time
  // sequence is already stale by the time this connection becomes visible.
  async start() {
    try {
      const { lastSeq } = await getPrisma().match.findUniqueOrThrow({
        where: { id: this.matchId }, select: { lastSeq: true },
      });
      if (lastSeq < this.cursor) throw new Error("Invalid replay cursor");
      await this.replayThrough(lastSeq);
      await this.drain();
    } catch {
      this.fail();
    }
  }

  enqueue(event: BallEvent | ChatEvent | CommentaryEvent) {
    if (this.stopped || event.matchId !== this.matchId) return;
    if (event.type === "ball" && (event.seq <= this.cursor || this.pending.has(event.seq))) return;
    if (this.pending.size + this.auxiliary.length >= MAX_PENDING || this.socket.bufferedAmount > 1024 * 1024) {
      this.fail(1013);
      return;
    }
    if (event.type !== "ball") this.auxiliary.push(event);
    else this.pending.set(event.seq, event);
    if (!this.draining) void this.drain().catch(() => this.fail());
  }

  // Coalesce database checks into the same writer as replay and live events.
  catchUp(lastSeq: number) {
    if (this.stopped || lastSeq <= this.cursor) return;
    this.committed = Math.max(this.committed, lastSeq);
    if (!this.draining) void this.drain().catch(() => this.fail());
  }

  private async drain() {
    this.draining = true;
    while (!this.stopped && (this.pending.size || this.auxiliary.length || this.committed > this.cursor)) {
      // Share the socket writer without letting a busy chat starve deliveries.
      const message = this.auxiliary.shift();
      if (message) await this.send(message);
      if (this.stopped) return;
      if (!this.pending.size) {
        await this.replayThrough(this.committed);
        continue;
      }
      const next = this.pending.get(this.cursor + 1);
      if (next) {
        await this.send(next);
      } else {
        // A later committed notification proves the intervening rows should exist.
        await this.replayThrough(Math.min(...this.pending.keys()) - 1);
      }
    }
    // No await between observing the empty queue and enabling live writes.
    this.draining = false;
  }

  private async replayThrough(lastSeq: number) {
    if (this.stopped || lastSeq <= this.cursor) return;
    for await (const event of readBallHistory(this.matchId, this.cursor, lastSeq)) {
      if (this.stopped) return;
      await this.send(event);
    }
    if (this.cursor !== lastSeq) throw new Error("Incomplete delivery history");
  }

  private async send(event: BallEvent | ChatEvent | CommentaryEvent) {
    if ((event.type === "ball" && event.seq !== this.cursor + 1) || this.socket.readyState !== WebSocket.OPEN) {
      throw new Error("Cannot continue ordered delivery");
    }
    await new Promise<void>((resolve, reject) => {
      this.socket.send(JSON.stringify(event), error => error ? reject(error) : resolve());
    });
    if (event.type !== "ball") return;
    this.cursor = event.seq;
    this.pending.delete(event.seq);
  }

  stop() {
    this.stopped = true;
    this.pending.clear();
    this.auxiliary.length = 0;
  }

  private fail(code = 1011) {
    this.stop();
    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.close(code, code === 1013 ? "Slow connection" : "Delivery replay failed");
    }
  }
}
