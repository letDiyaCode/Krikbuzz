export const statuses = {
  LIVE: "Live", SCHEDULED: "Upcoming", COMPLETED: "Completed", ABANDONED: "Abandoned",
};

export type Match = {
  id: string;
  title: string;
  status: keyof typeof statuses;
  homeTeamId: string;
  awayTeamId: string;
  lastSeq: number;
  currentCycle: number;
  currentInnings: number;
  oversLimit: number;
  innings: { battingTeamId: string; runs: number; wickets: number; legalBalls: number }[];
};

export type Ball = {
  type: "ball";
  matchId: string;
  cycleId: string;
  seq: number;
  innings: number;
  over: number;
  commentary: string | null;
  delivery: {
    deliveryInOver: number; strikerId: string; bowlerId: string; batRuns: number; totalRuns: number;
    wides: number; noBalls: number; byes: number; legByes: number;
    dismissal: string | null; legal: boolean;
  };
  scoreAfter: { runs: number; wickets: number; legalBalls: number; runRate: number };
};

export const overs = (balls: number) => `${Math.floor(balls / 6)}.${balls % 6}`;
export const teamName = (id: string) => id.replace(/[_-]/g, " ").replace(/\b\w/g, c => c.toUpperCase());

// The closing ball carries the final score for the old innings. Keep it when the chase opens.
export function applyBall(match: Match, ball: Ball): Match {
  const cycle = Number(ball.cycleId.slice(1));
  const innings = cycle === match.currentCycle ? [...match.innings] : [];
  const { runs, wickets, legalBalls } = ball.scoreAfter;
  const battingTeamId = ball.innings === 1 ? match.homeTeamId : match.awayTeamId;
  innings[ball.innings - 1] = { battingTeamId, runs, wickets, legalBalls };
  const ended = wickets >= 10 || legalBalls >= match.oversLimit * 6 ||
    (ball.innings === 2 && runs > innings[0].runs);
  if (ended && ball.innings === 1) {
    innings.push({ battingTeamId: match.awayTeamId, runs: 0, wickets: 0, legalBalls: 0 });
  }
  return {
    ...match, lastSeq: ball.seq, currentCycle: cycle, innings,
    currentInnings: innings.length, status: ended && ball.innings === 2 ? "COMPLETED" : "LIVE",
  };
}
