import { readBallHistory } from "../engine/history.js";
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
  private readonly subscribers = new Map<string, Set<ManagedClient>>();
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

  async replayAndSubscribe(client: ManagedClient, matchId: string, since: number, lastSeq: number) {
    try {
      if (since < lastSeq) {
        for await (const event of readBallHistory(matchId, since, lastSeq)) {
          if (this.stopping || client.readyState !== WebSocket.OPEN) return;
          // Wait for each write so a long replay cannot fill the socket buffer.
          await new Promise<void>((resolve, reject) => {
            client.send(JSON.stringify(event), error => error ? reject(error) : resolve());
          });
        }
      }
      if (!this.stopping && client.readyState === WebSocket.OPEN) this.subscribe(client, matchId);
    } catch {
      if (client.readyState === WebSocket.OPEN) client.close(1011, "Delivery replay failed");
    }
  }

  private subscribe(client: ManagedClient, matchId: string) {
    const group = this.subscribers.get(matchId) ?? new Set<ManagedClient>();
    this.subscribers.set(matchId, group);
    group.add(client);
    client.once("close", () => {
      group.delete(client);
      if (!group.size) this.subscribers.delete(matchId);
    });
  }

  broadcast(event: BallEvent) {
    const group = this.subscribers.get(event.matchId);
    if (!group || this.stopping) return;
    const message = JSON.stringify(event);
    for (const client of group) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (client.bufferedAmount > 1024 * 1024) {
        client.close(1013, "Slow connection");
        continue;
      }
      try {
        client.send(message, error => {
          if (error) client.terminate();
        });
      } catch {
        client.terminate();
      }
    }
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
