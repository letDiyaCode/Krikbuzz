import { RedisBus, type MatchEvent } from "./redisBus.js";
import { getPrisma } from "../database/prisma.js";
import { BallStream } from "./ballStream.js";
import { randomUUID } from "node:crypto";
import { WebSocket, WebSocketServer, type ServerOptions } from "ws";

class ManagedClient extends WebSocket {
  readonly clientId = randomUUID();
  awaitingPong = false;
}

// ws owns the active connection set. The match index only routes live events.
export class ConnectionManager extends WebSocketServer<typeof ManagedClient> {
  private readonly heartbeat: NodeJS.Timeout;
  private readonly subscribers = new Map<string, Set<BallStream>>();
  private stopping = false;

  private readonly bus?: RedisBus;
  private readonly repairTimer?: NodeJS.Timeout;
  private checking = false;

  constructor(options: ServerOptions, redisUrl?: string) {
    super({ ...options, WebSocket: ManagedClient, clientTracking: true });

    if (redisUrl) {
      this.bus = new RedisBus(redisUrl, event => this.broadcast(event), () => void this.reconcile());
      // A publisher can fail independently of every subscriber, even on the final ball.
      this.repairTimer = setInterval(() => void this.reconcile(), 2000).unref();
      this.once("close", () => this.stopBus());
    }

    this.on("connection", client => {
      client.on("error", error => {
        console.error("WebSocket connection error", client.clientId, error.name);
        client.terminate();
      });
      client.on("pong", () => { client.awaitingPong = false; });
      client.once("close", code => {
        console.info("WebSocket disconnected", client.clientId, code);
      });
    });

    this.heartbeat = setInterval(() => {
      for (const client of this.clients) {
        if (client.readyState !== WebSocket.OPEN) continue;
        if (client.awaitingPong) {
          client.terminate();
          continue;
        }
        client.awaitingPong = true;
        client.ping(undefined, undefined, error => {
          if (error) client.terminate();
        });
      }
    }, 30_000).unref();
    this.once("close", () => clearInterval(this.heartbeat));
  }

  subscribe(client: ManagedClient, matchId: string, since: number) {
    const group = this.subscribers.get(matchId) ?? new Set<BallStream>();
    this.subscribers.set(matchId, group);
    const stream = new BallStream(client, matchId, since);
    group.add(stream);
    if (group.size === 1) this.bus?.watch(matchId, true);
    client.once("close", () => {
      stream.stop();
      group.delete(stream);
      if (!group.size) {
        this.subscribers.delete(matchId);
        this.bus?.watch(matchId, false);
      }
    });
    void stream.start();
  }

  private async reconcile() {
    if (this.checking || this.stopping || !this.subscribers.size) return;
    this.checking = true;
    try {
      const matches = await getPrisma().match.findMany({
        where: { id: { in: [...this.subscribers.keys()] } }, select: { id: true, lastSeq: true },
      });
      if (this.stopping) return;
      for (const { id, lastSeq } of matches) {
        for (const stream of this.subscribers.get(id) ?? []) stream.catchUp(lastSeq);
      }
    } catch {
      console.error("PostgreSQL delivery reconciliation failed, will retry");
    } finally {
      this.checking = false;
    }
  }

  private stopBus() {
    clearInterval(this.repairTimer);
    this.bus?.stop();
  }

  publish(event: MatchEvent) {
    if (this.stopping) return;
    this.broadcast(event);
    this.bus?.publish(event);
  }

  broadcast(event: MatchEvent) {
    const group = this.subscribers.get(event.matchId);
    if (!group || this.stopping) return;
    for (const stream of group) stream.enqueue(event);
  }

  shutdown() {
    if (this.stopping) return;
    this.stopping = true;
    this.stopBus();
    clearInterval(this.heartbeat);
    const deadline = setTimeout(() => {
      for (const client of this.clients) client.terminate();
    }, 5000).unref();
    this.once("close", () => clearTimeout(deadline));
    this.close();
    for (const client of this.clients) client.close(1012, "Service restart");
  }
}
