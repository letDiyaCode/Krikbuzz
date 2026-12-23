import {
  BALLS_PER_OVER, WICKETS_PER_INNINGS, completesOver, isLegalDelivery,
  isValidDelivery, shouldSwapEnds,
} from "./rules.js";
import type { DeliveryOutcome, InningsScore, ScoredDelivery } from "./types.js";

function checkCount(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("Score counts must be nonnegative safe integers");
  }
}

export function formatOvers(legalBalls: number): string {
  checkCount(legalBalls);
  return `${Math.floor(legalBalls / BALLS_PER_OVER)}.${legalBalls % BALLS_PER_OVER}`;
}

export function runRate({ runs, legalBalls }: Pick<InningsScore, "runs" | "legalBalls">): number {
  checkCount(runs);
  checkCount(legalBalls);
  return legalBalls === 0 ? 0 : runs * BALLS_PER_OVER / legalBalls;
}

export function scoreDelivery(
  before: InningsScore,
  ball: DeliveryOutcome,
  { crossedOnRunOut = false } = {},
): ScoredDelivery {
  checkCount(before.runs);
  checkCount(before.wickets);
  checkCount(before.legalBalls);
  if (before.wickets >= WICKETS_PER_INNINGS) throw new RangeError("Batting side is all out");
  if (!isValidDelivery(ball) || (crossedOnRunOut && ball.dismissal !== "RUN_OUT")) {
    throw new Error("Invalid delivery outcome");
  }

  const { batRuns, wides, noBalls, byes, legByes, dismissedPlayerId } = ball;
  const extraRuns = wides + noBalls + byes + legByes;
  const totalRuns = batRuns + extraRuns;
  const bowlerRuns = batRuns + wides + noBalls;
  const legal = isLegalDelivery(ball);
  const score = {
    runs: before.runs + totalRuns,
    wickets: before.wickets + Number(ball.dismissal !== null),
    legalBalls: before.legalBalls + Number(legal),
  };
  checkCount(score.runs);
  checkCount(score.legalBalls);
  const overCompleted = completesOver(score.legalBalls, legal);

  // Remove the automatic penalty. Boundary allowances are even and do not change parity.
  const runningParity = (totalRuns - noBalls - Number(wides > 0)) % 2;
  const swap = shouldSwapEnds(runningParity, overCompleted) !== crossedOnRunOut;
  const striker = ball.strikerId === dismissedPlayerId ? null : ball.strikerId;
  const partner = ball.nonStrikerId === dismissedPlayerId ? null : ball.nonStrikerId;

  return {
    delivery: { ...ball, totalRuns, bowlerRuns, legal },
    extraRuns,
    score,
    overCompleted,
    nextStrikerId: swap ? partner : striker,
    nextNonStrikerId: swap ? striker : partner,
  };
}
