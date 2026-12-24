import type { CommentaryEvent } from "../modules/ai/commentary.js";
import type { ChatEvent } from "../modules/chat/service.js";
import { BallStream } from "./ballStream.js";
import type { BallEvent } from "../engine/ballEvents.js";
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

  constructor(options: ServerOptions) {
    super({ ...options, WebSocket: ManagedClient, clientTracking: true });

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
    client.once("close", () => {
      stream.stop();
      group.delete(stream);
      if (!group.size) this.subscribers.delete(matchId);
    });
    void stream.start();
  }

  broadcast(event: BallEvent | ChatEvent | CommentaryEvent) {
    const group = this.subscribers.get(event.matchId);
    if (!group || this.stopping) return;
    for (const stream of group) stream.enqueue(event);
  }

  shutdown() {
    if (this.stopping) return;
    this.stopping = true;
    clearInterval(this.heartbeat);
    const deadline = setTimeout(() => {
      for (const client of this.clients) client.terminate();
    }, 5000).unref();
    this.once("close", () => clearTimeout(deadline));
    this.close();
    for (const client of this.clients) client.close(1012, "Service restart");
  }
}
