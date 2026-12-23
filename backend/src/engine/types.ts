import type { Ball, Innings, Match } from "../generated/prisma/client.js";

export type { InningsStatus, MatchStatus } from "../generated/prisma/enums.js";

// The simulator supports delivery dismissals only, a subset of the database enum.
export const DISMISSALS = [
  "BOWLED", "CAUGHT", "LBW", "RUN_OUT", "STUMPED", "HIT_WICKET",
] as const satisfies readonly NonNullable<Ball["dismissal"]>[];
export type DismissalType = typeof DISMISSALS[number];

export const EXTRA_TYPES = ["wides", "noBalls", "byes", "legByes"] as const satisfies readonly (keyof Ball)[];
export type ExtraType = typeof EXTRA_TYPES[number];

// A nullable dismissal is the wicket indicator. Keep both fields present together.
export type DeliveryOutcome = Readonly<
  Pick<Ball, ExtraType | "batRuns" | "strikerId" | "nonStrikerId" | "bowlerId"> &
  (
    | { dismissal: null; dismissedPlayerId: null }
    | { dismissal: DismissalType; dismissedPlayerId: string }
  )
>;

// Contract for the future scorer. Concessions are derived, not stored on Ball.
export type DeliveryResult = DeliveryOutcome & Readonly<
  Pick<Ball, "totalRuns" | "legal"> & { bowlerRuns: number }
>;

export type MatchState = Readonly<Pick<Match,
  "id" | "homeTeamId" | "awayTeamId" | "status" | "currentCycle" |
  "currentInnings" | "oversLimit" | "lastSeq"
>>;

export type InningsState = Readonly<Pick<Innings,
  "id" | "matchId" | "cycle" | "number" | "battingTeamId" | "bowlingTeamId" |
  "runs" | "wickets" | "legalBalls" | "status"
>>;

export type InningsScore = Pick<InningsState, "runs" | "wickets" | "legalBalls">;

export type ScoredDelivery = Readonly<{
  delivery: DeliveryResult;
  extraRuns: number;
  score: InningsScore;
  overCompleted: boolean;
  // A vacant end is filled by the innings manager.
  nextStrikerId: string | null;
  nextNonStrikerId: string | null;
}>;
