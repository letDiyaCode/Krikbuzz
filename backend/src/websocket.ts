import type { IncomingMessage, Server } from "node:http";
import { WebSocketServer } from "ws";
import { env } from "./config/env.js";

export function attachWebSocketServer(server: Server) {
  const sockets = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload: 64 * 1024,
    // Browser CORS middleware does not cover WebSocket upgrades.
    verifyClient: ({ req }: { req: IncomingMessage }) => {
      const origin = req.headers.origin;
      return origin === undefined || origin === env.frontendOrigin;
    },
  });

  sockets.on("connection", (client) => {
    console.info("WebSocket connected");
    client.on("error", (error) => {
      console.error("WebSocket connection error:", error.message);
    });
    client.once("close", (code) => {
      console.info("WebSocket disconnected:", code);
    });
  });

  return sockets;
}
