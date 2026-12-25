import { onCommentarySaved } from "./modules/ai/commentary.js";
import { onChatCommitted } from "./modules/chat/service.js";
import type { IncomingMessage, Server } from "node:http";
import type { VerifyClientCallbackAsync } from "ws";
import { env } from "./config/env.js";
import { getPrisma } from "./database/prisma.js";
import { onBallCommitted } from "./engine/ballEvents.js";
import { ConnectionManager } from "./realtime/connectionManager.js";

const attached = Symbol("websocket");
type SocketHost = Server & { [attached]?: ConnectionManager };

export function attachWebSocketServer(server: SocketHost) {
  if (server[attached]) return server[attached];

  const verified = new WeakMap<IncomingMessage, { matchId: string; since: number }>();
  const verifyClient: VerifyClientCallbackAsync = ({ req }, done) => {
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== env.frontendOrigin) return done(false, 401);

    const params = new URL(req.url ?? "/", "http://localhost").searchParams;
    const ids = params.getAll("matchId");
    if (ids.length !== 1 || !/^[A-Za-z0-9_-]{1,128}$/.test(ids[0])) return done(false, 400);
    const id = ids[0];

    const cursors = params.getAll("since");
    const raw = cursors[0] ?? "0";
    const since = Number(raw);
    if (cursors.length > 1 || !/^\d+$/.test(raw) || !Number.isSafeInteger(since)) {
      return done(false, 400);
    }

    const lookup = async () => getPrisma().match.findUnique({ where: { id }, select: { id: true, lastSeq: true } });
    void lookup().then(match => {
      if (!match) return done(false, 404);
      if (since > match.lastSeq) return done(false, 409);
      verified.set(req, { matchId: match.id, since });
      done(true);
    }, () => done(false, 503));
  };

  const sockets = new ConnectionManager({
    server,
    path: "/ws",
    maxPayload: 64 * 1024,
    verifyClient,
  }, env.redisUrl);
  server[attached] = sockets;
  sockets.on("connection", (client, req) => {
    const subscription = verified.get(req);
    if (!subscription) return client.terminate();
    const { matchId, since } = subscription;
    sockets.subscribe(client, matchId, since);
  });
  const unsubscribeCommentary = onCommentarySaved(event => sockets.publish(event));
  const unsubscribeChat = onChatCommitted(event => sockets.publish(event));
  const unsubscribeBalls = onBallCommitted(event => sockets.publish(event));
  sockets.once("close", () => {
    unsubscribeBalls();
    unsubscribeChat();
    unsubscribeCommentary();
    delete server[attached];
  });
  return sockets;
}
