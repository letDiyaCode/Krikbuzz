"use client";

import { loadMatches, saveScorecards } from "./scorecards";
import { useChat } from "./use-chat";
import { useEffect, useRef, useState } from "react";
import { matchSocketUrl, request } from "./api";
import { applyBall, type Ball, type Match } from "./match";

const RECENT = 60;
type Snapshot = { match: Match; feed: Ball[] };
type Connection = "Connecting" | "Connected" | "Reconnecting" | "Not found";

export function useLiveMatch(id: string) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [connection, setConnection] = useState<Connection>("Connecting");
  const retryNow = useRef<(() => void) | null>(null);
  const { path, merge, refresh, messages, failed } = useChat(id);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let socket: WebSocket | undefined;
    let retryTimer: ReturnType<typeof setTimeout>;
    let deadline: ReturnType<typeof setTimeout>;
    let failures = 0;
    let current: Snapshot | undefined;

    function reconnect() {
      if (signal.aborted) return;
      clearTimeout(deadline);
      setConnection("Reconnecting");
      const delay = Math.min(15_000, 500 * 2 ** Math.min(failures++, 5));
      const resume = () => {
        clearTimeout(retryTimer);
        retryNow.current = null;
        void connect();
      };
      retryNow.current = resume;
      retryTimer = setTimeout(resume, delay * (0.8 + Math.random() * 0.4));
    }

    function receive(ball: Ball) {
      if (!current || ball.matchId !== id || ball.seq <= current.match.lastSeq) return;
      if (ball.seq !== current.match.lastSeq + 1) throw new Error("Sequence gap");
      const match = applyBall(current.match, ball);
      const feed = match.currentCycle === current.match.currentCycle ? current.feed : [];
      current = { match, feed: [ball, ...feed.slice(0, RECENT - 1)] };
      saveScorecards([match]);
      setSnapshot(current);
    }

    function commentary(seq: number, text: string) {
      if (!current || !current.feed.some(b => b.seq === seq && b.commentary !== text)) return;
      current = { ...current, feed: current.feed.map(b => b.seq === seq ? { ...b, commentary: text } : b) };
      setSnapshot(current);
    }

    async function connect() {
      try {
        // Bootstrap once. Even after a long outage, replay every missed ball from the saved cursor.
        if (!current) {
          const matches = await loadMatches(signal);
          if (signal.aborted) return;
          const match = matches.find(m => m.id === id);
          if (!match) {
            setSnapshot(undefined);
            setConnection("Not found");
            return;
          }
          const since = Math.max(0, match.lastSeq - RECENT);
          const { balls } = await request<{ balls: Ball[] }>(
            `/matches/${encodeURIComponent(id)}/balls?since=${since}`, { signal },
          );
          if (signal.aborted) return;
          const feed = balls.filter(b => b.seq <= match.lastSeq && b.cycleId === `c${match.currentCycle}`).reverse();
          current = { match, feed };
          setSnapshot(current);
        }
        const client = new WebSocket(matchSocketUrl(id, current.match.lastSeq));
        socket = client;
        deadline = setTimeout(() => client.close(), 12_000);
        client.onopen = () => {
          if (signal.aborted) return;
          clearTimeout(deadline);
          setConnection("Connected");
          void refresh(signal);
          failures = 0;
          // The ball cursor cannot replay commentary saved while the socket was offline.
          if (current?.feed.some(b => !b.commentary)) {
            const since = Math.max(0, current.match.lastSeq - RECENT);
            void request<{ balls: Ball[] }>(`/matches/${encodeURIComponent(id)}/balls?since=${since}`, { signal })
              .then(({ balls }) => {
                if (signal.aborted || client !== socket) return;
                for (const ball of balls) if (ball.commentary) commentary(ball.seq, ball.commentary);
              }).catch(() => { /* Live events can still supply pending lines. */ });
          }
        };
        client.onmessage = ({ data }) => {
          if (signal.aborted || client.readyState !== WebSocket.OPEN) return;
          try {
            const event = JSON.parse(data);
            if (event.matchId !== id) return;
            if (event.type === "ball") receive(event);
            if (event.type === "chat") merge([event]);
            if (event.type === "commentary" && typeof event.text === "string") commentary(event.ballSeq, event.text);
          } catch {
            client.close();
          }
        };
        client.onclose = reconnect;
      } catch {
        reconnect();
      }
    }

    const resume = () => retryNow.current?.();
    window.addEventListener("online", resume);
    void connect();
    return () => {
      window.removeEventListener("online", resume);
      retryNow.current = null;
      controller.abort();
      clearTimeout(retryTimer);
      clearTimeout(deadline);
      socket?.close();
    };
  }, [id, merge, refresh]);

  return { snapshot, connection, chat: { id, path, messages, failed, refresh, merge }, retry: () => retryNow.current?.() };
}
