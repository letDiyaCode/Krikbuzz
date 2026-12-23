import { DISMISSALS, EXTRA_TYPES } from "./types.js";
import type { DeliveryOutcome, InningsState, MatchState } from "./types.js";

export const BALLS_PER_OVER = 6;
export const WICKETS_PER_INNINGS = 10;
export const INNINGS_PER_MATCH = 2;
export const BAT_RUNS = [0, 1, 2, 3, 4, 6] as const;

export function isLegalDelivery(ball: Pick<DeliveryOutcome, "wides" | "noBalls">): boolean {
  return ball.wides === 0 && ball.noBalls === 0;
}

// Validate a candidate outcome before deriving any score or changing state.
export function isValidDelivery(ball: DeliveryOutcome): boolean {
  const { strikerId, nonStrikerId, bowlerId, batRuns, wides, noBalls, byes, legByes,
    dismissal, dismissedPlayerId } = ball;
  const players = [strikerId, nonStrikerId, bowlerId];
  if (players.some(id => typeof id !== "string" || !id.trim()) || new Set(players).size !== 3) {
    return false;
  }

  if (!BAT_RUNS.some(runs => runs === batRuns)) return false;
  if (EXTRA_TYPES.some(key => !Number.isSafeInteger(ball[key]) || ball[key] < 0)) return false;
  if (noBalls > 1 || (wides && (batRuns || noBalls || byes || legByes))) return false;
  if ((byes && legByes) || (batRuns && (byes || legByes))) return false;

  if (dismissal === null) return dismissedPlayerId === null;
  if (!DISMISSALS.includes(dismissal)) return false;
  if (dismissal === "RUN_OUT") {
    // In the supported outcome set six off the bat is a boundary.
    return batRuns !== 6 && (dismissedPlayerId === strikerId || dismissedPlayerId === nonStrikerId);
  }

  // Other supported dismissals affect only the striker, with no completed runs.
  if (dismissedPlayerId !== strikerId || noBalls || batRuns || byes || legByes) return false;
  return wides === 0 || (wides === 1 && (dismissal === "STUMPED" || dismissal === "HIT_WICKET"));
}

// Count after the attempt. An illegal ball at a multiple of six cannot end an over.
export function completesOver(legalBallsAfter: number, legal: boolean): boolean {
  return legal && legalBallsAfter > 0 && legalBallsAfter % BALLS_PER_OVER === 0;
}

// Exclude penalties and boundary allowances. Replacement batters are handled separately.
export function shouldSwapEnds(completedRuns: number, overEnded: boolean): boolean {
  if (!Number.isSafeInteger(completedRuns) || completedRuns < 0) {
    throw new RangeError("Completed runs must be a nonnegative integer");
  }
  return (completedRuns % 2 === 1) !== overEnded;
}

export function isInningsComplete(
  innings: Pick<InningsState, "legalBalls" | "wickets" | "runs" | "number">,
  oversLimit: MatchState["oversLimit"],
  target?: number,
): boolean {
  return innings.wickets >= WICKETS_PER_INNINGS ||
    innings.legalBalls >= oversLimit * BALLS_PER_OVER ||
    (innings.number === INNINGS_PER_MATCH && target !== undefined && innings.runs >= target);
}

export function isMatchComplete(innings: Pick<InningsState, "number" | "status">): boolean {
  return innings.number === INNINGS_PER_MATCH && innings.status === "COMPLETED";
}
