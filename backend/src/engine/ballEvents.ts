import type { Ball } from "../generated/prisma/client.js";
import { runRate } from "./scoring.js";
import type { InningsScore, InningsState } from "./types.js";
import type { Transition } from "./state.js";

export function toBallEvent({ ball, scored, completedInnings, next }: Transition & { ball: Ball }) {
  // The closing delivery belongs to the old innings, even after a transition.
  const innings = completedInnings ?? next.innings;
  return formatBallEvent(ball, innings, scored.score, scored.delivery.bowlerRuns);
}

export function formatBallEvent(
  ball: Ball,
  innings: Pick<InningsState, "cycle" | "number">,
  score: InningsScore,
  bowlerRuns: number,
) {
  return {
    type: "ball" as const,
    matchId: ball.matchId,
    seq: ball.seq,
    cycleId: `c${innings.cycle}`,
    innings: innings.number,
    over: ball.over,
    delivery: { ...ball, bowlerRuns },
    scoreAfter: { ...score, runRate: runRate(score) },
    commentary: null as string | null,
    createdAt: ball.createdAt,
  };
}

export type BallEvent = ReturnType<typeof toBallEvent>;
type Listener = (event: BallEvent) => void;
const listeners = new Set<Listener>();

export function onBallCommitted(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function publishBall(event: BallEvent) {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // A failed notification must never cause a committed write to be retried.
      console.error("Ball notification failed", event.matchId, event.seq);
    }
  }
}
