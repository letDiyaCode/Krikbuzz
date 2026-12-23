import { BALLS_PER_OVER, isInningsComplete, isMatchComplete, isValidDelivery } from "./rules.js";
import { scoreDelivery } from "./scoring.js";
import type { DeliveryOutcome, InningsState, MatchState, ScoredDelivery } from "./types.js";

// Database IDs for new innings are assigned by the persistence layer.
type Innings = Omit<InningsState, "id">;
type Players = Pick<DeliveryOutcome, "strikerId" | "nonStrikerId" | "bowlerId">;

export interface GameState {
  readonly match: MatchState;
  readonly innings: Innings;
  readonly players: Players | null;
  readonly target: number | null;
  readonly attemptsInOver: number;
  readonly result: { winnerTeamId: string | null } | null;
}

export interface Transition {
  readonly next: GameState;
  readonly scored: ScoredDelivery;
  readonly over: number;
  readonly deliveryInOver: number;
  readonly completedInnings: Innings | null;
}

const player = (team: string, position: number) => `${team}:${position}`;

// Positions 7–11 bowl in rotation, four overs each in a full T20 innings.
function bowler(innings: Innings): string {
  const completedOvers = Math.floor(innings.legalBalls / BALLS_PER_OVER);
  return player(innings.bowlingTeamId, 7 + completedOvers % 5);
}

function openInnings(match: MatchState, target: number | null): GameState {
  const first = match.currentInnings === 1;
  const battingTeamId = first ? match.homeTeamId : match.awayTeamId;
  const innings: Innings = {
    matchId: match.id, cycle: match.currentCycle, number: match.currentInnings,
    battingTeamId, bowlingTeamId: first ? match.awayTeamId : match.homeTeamId,
    runs: 0, wickets: 0, legalBalls: 0, status: "IN_PROGRESS",
  };
  return {
    match, innings, target, attemptsInOver: 0, result: null,
    players: {
      strikerId: player(battingTeamId, 1),
      nonStrikerId: player(battingTeamId, 2),
      bowlerId: bowler(innings),
    },
  };
}

export function startMatch(match: MatchState): GameState {
  if (!Number.isSafeInteger(match.oversLimit) || match.oversLimit < 1 ||
      !match.homeTeamId.trim() || !match.awayTeamId.trim() || match.homeTeamId === match.awayTeamId ||
      match.currentInnings !== 1 || match.currentCycle < 1 ||
      (match.status !== "SCHEDULED" && match.status !== "LIVE")) {
    throw new Error("Invalid opening match state");
  }
  return openInnings({ ...match, status: "LIVE" }, null);
}

export function startNextCycle(state: GameState): GameState {
  if (state.match.status !== "COMPLETED" || !state.result) {
    throw new Error("Cannot restart an unfinished match");
  }
  return startMatch({
    ...state.match, currentCycle: state.match.currentCycle + 1,
    currentInnings: 1, status: "LIVE",
  });
}

// Stop at the winning run. A boundary is credited in full unless the penalty
// alone ended the chase before the ball reached the boundary.
function limitChase(ball: DeliveryOutcome, needed: number): DeliveryOutcome {
  const penalty = ball.noBalls + Number(ball.wides > 0);
  const runs = ball.batRuns + ball.byes + ball.legByes + ball.wides - Number(ball.wides > 0);
  if (penalty + runs < needed) return ball;
  const remaining = needed - penalty;
  const credited = remaining === 0 ? 0 : runs >= 4 ? runs : remaining;
  return {
    ...ball, dismissal: null, dismissedPlayerId: null,
    batRuns: ball.batRuns ? credited : 0,
    wides: ball.wides ? 1 + credited : 0,
    byes: ball.byes ? credited : 0,
    legByes: ball.legByes ? credited : 0,
  };
}

export function advanceMatch(
  state: GameState, ball: DeliveryOutcome, options: { crossedOnRunOut?: boolean } = {},
): Transition {
  const { match, innings, players, target } = state;
  if (match.status !== "LIVE" || innings.status !== "IN_PROGRESS" || !players ||
      isInningsComplete(innings, match.oversLimit, target ?? undefined)) {
    throw new Error("No active innings");
  }
  if (!isValidDelivery(ball) || ball.strikerId !== players.strikerId ||
      ball.nonStrikerId !== players.nonStrikerId || ball.bowlerId !== players.bowlerId) {
    throw new Error("Invalid delivery for current players");
  }

  const outcome = target === null ? ball : limitChase(ball, target - innings.runs);
  const scored = scoreDelivery(innings, outcome, outcome.dismissal ? options : {});
  const over = Math.floor(innings.legalBalls / BALLS_PER_OVER) + 1;
  const deliveryInOver = state.attemptsInOver + 1;
  const updated = { ...innings, ...scored.score };
  const event = { scored, over, deliveryInOver };

  if (!isInningsComplete(updated, match.oversLimit, target ?? undefined)) {
    const replacement = player(innings.battingTeamId, updated.wickets + 2);
    const next = {
      ...state, innings: updated, attemptsInOver: scored.overCompleted ? 0 : deliveryInOver,
      players: {
        strikerId: scored.nextStrikerId ?? replacement,
        nonStrikerId: scored.nextNonStrikerId ?? replacement,
        bowlerId: bowler(updated),
      },
    };
    return { ...event, next, completedInnings: null };
  }

  const completedInnings: Innings = { ...updated, status: "COMPLETED" };
  if (!isMatchComplete(completedInnings)) {
    const next = openInnings({ ...match, currentInnings: 2 }, updated.runs + 1);
    return { ...event, next, completedInnings };
  }

  if (target === null) throw new Error("Missing chase target");
  const winnerTeamId = updated.runs >= target ? innings.battingTeamId
    : updated.runs === target - 1 ? null : innings.bowlingTeamId;
  const next: GameState = {
    ...state, match: { ...match, status: "COMPLETED" }, innings: completedInnings,
    players: null, result: { winnerTeamId },
    attemptsInOver: scored.overCompleted ? 0 : deliveryInOver,
  };
  return { ...event, next, completedInnings };
}
