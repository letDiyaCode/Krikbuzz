import { randomUUID } from "node:crypto";
import { WebSocket, WebSocketServer, type ServerOptions } from "ws";

class ManagedClient extends WebSocket {
  readonly clientId = randomUUID();
  awaitingPong = false;
}

// ws owns the clients set and removes each socket on close. Keep lifecycle
// state on that same socket so there is no second registry to synchronize.
export class ConnectionManager extends WebSocketServer<typeof ManagedClient> {
  private readonly heartbeat: NodeJS.Timeout;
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
