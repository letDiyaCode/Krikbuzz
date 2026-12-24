import type { IncomingMessage, Server } from "node:http";
import { ConnectionManager } from "./realtime/connectionManager.js";
import { env } from "./config/env.js";

const attached = Symbol("websocket");
type SocketHost = Server & { [attached]?: ConnectionManager };

export function attachWebSocketServer(server: SocketHost) {
  if (server[attached]) return server[attached];

  const sockets = new ConnectionManager({
    server,
    path: "/ws",
    maxPayload: 64 * 1024,
    // Browser CORS middleware does not cover WebSocket upgrades.
    verifyClient: ({ req }: { req: IncomingMessage }) => {
      const origin = req.headers.origin;
      return origin === undefined || origin === env.frontendOrigin;
    },
  });

  server[attached] = sockets;
  sockets.once("close", () => { delete server[attached]; });
  return sockets;
}
