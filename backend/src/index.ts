import { createServer } from "node:http";
import { app } from "./app.js";
import { env } from "./config/env.js";
import { attachWebSocketServer } from "./websocket.js";
import { disconnectDatabase } from "./database/prisma.js";
import { demoSimulator } from "./engine/simulator.js";

const server = createServer(app);
const sockets = attachWebSocketServer(server);
let stopping = false;

function shutdown() {
  if (stopping) return;
  stopping = true;

  console.info("Shutting down HTTP and WebSocket servers");
  const drained = new Promise<void>(resolve => server.close(() => resolve()));
  void Promise.all([drained, demoSimulator.stop()])
    .then(() => disconnectDatabase())
    .catch(() => {
      console.error("Database shutdown failed");
      process.exitCode = 1;
    });
  sockets.close();
  for (const client of sockets.clients) {
    client.close(1012, "Service restart");
  }

  // Allow active requests and WebSocket close handshakes time to finish.
  setTimeout(() => {
    server.closeAllConnections();
    for (const client of sockets.clients) client.terminate();
  }, 5000).unref();
}

// ws forwards errors from the attached HTTP server, including listen failures.
sockets.on("error", (error) => {
  console.error("Server error:", error.message);
  process.exitCode = 1;
  shutdown();
});

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

server.listen(env.port, () => {
  if (stopping) return;
  if (env.databaseUrl) demoSimulator.start();
  else console.warn("Demo simulator disabled: DATABASE_URL is missing");
  console.info(`Krikbuzz HTTP and WebSocket server listening on port ${env.port}`);
});
