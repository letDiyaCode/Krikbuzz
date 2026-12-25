// Run in a separate process so the in-memory commit listeners cannot reach the peer.
import { once } from "node:events";
import { createServer } from "node:http";
import { app } from "../../dist/app.js";
import { attachWebSocketServer } from "../../dist/websocket.js";
import { persistDelivery } from "../../dist/engine/persistence.js";
import { disconnectDatabase } from "../../dist/database/prisma.js";

const server = createServer(app);
const hub = attachWebSocketServer(server);
server.listen(0, "127.0.0.1");
await Promise.all([once(server, "listening"), once(hub.bus.publisher, "ready")]);
process.send({ port: server.address().port });
process.on("message", async ({ matchId, count, deliveries }) => {
  try {
    if (deliveries) {
      for (const value of deliveries) {
        await persistDelivery(matchId, players => ({ outcome: {
          ...players, batRuns: value === "W" ? 0 : value, wides: 0, noBalls: 0, byes: 0, legByes: 0,
          dismissal: value === "W" ? "BOWLED" : null,
          dismissedPlayerId: value === "W" ? players.strikerId : null,
        } }));
      }
    } else if (count) await Promise.all(Array.from({ length: count }, () => persistDelivery(matchId)));
    else if (hub.bus.publisher.status !== "ready") await once(hub.bus.publisher, "ready");
    process.send({ ok: true });
  } catch (error) {
    process.send({ error: error.message });
  }
});
process.on("disconnect", async () => {
  hub.shutdown();
  server.close();
  await disconnectDatabase();
});
