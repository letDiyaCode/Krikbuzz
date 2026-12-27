import { startWicketWorker } from "./modules/notifications/worker.js";
import { startSummaryWorker } from "./modules/ai/inningsSummary.js";
import { startCommentaryWorker } from "./modules/ai/commentary.js";
import { createServer } from "node:http";
import { app } from "./app.js";
import { env } from "./config/env.js";
import { attachWebSocketServer } from "./websocket.js";
import { disconnectDatabase } from "./database/prisma.js";
import { demoSimulator } from "./engine/simulator.js";

const server = createServer(app);
const sockets = attachWebSocketServer(server);
let stopping = false;
let stopWickets: (() => Promise<void>) | undefined;
let stopSummaries: (() => Promise<void>) | undefined;
let stopCommentary: (() => Promise<void>) | undefined;

function shutdown() {
  if (stopping) return;
  stopping = true;

  console.info("Shutting down HTTP and WebSocket servers");
  const drained = new Promise<void>(resolve => server.close(() => resolve()));
  void Promise.all([drained, demoSimulator.stop(), stopCommentary?.(), stopSummaries?.(), stopWickets?.()])
    .then(() => disconnectDatabase())
    .catch(() => {
      console.error("Database shutdown failed");
      process.exitCode = 1;
    });
  sockets.shutdown();
  setTimeout(() => server.closeAllConnections(), 5000).unref();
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
  if (!env.geminiKey) {
    console.warn("Gemini disabled: set GEMINI_API_KEY on this backend and redeploy. Commentary is paused, summaries and answers use scorecard data, and production chat is blocked.");
  } else {
    console.info("GEMINI_API_KEY is configured. Provider access has not yet been verified.");
  }
  stopCommentary = startCommentaryWorker();
  if (env.databaseUrl && env.vapid) stopWickets = startWicketWorker();
  if (env.databaseUrl) stopSummaries = startSummaryWorker();
  if (!env.simulatorEnabled) console.info("Demo simulator disabled on this instance");
  else if (env.databaseUrl) demoSimulator.start();
  else console.warn("Demo simulator disabled: DATABASE_URL is missing");
  console.info(`Krikbuzz HTTP and WebSocket server listening on port ${env.port}`);
});
