import { request } from "./api";
import type { Match } from "./match";

const CACHE_KEY = "krikbuzz:scorecards:v1";

function scorecard(match: Match) {
  return {
    id: match.id, title: match.title, cycle: match.currentCycle, seq: match.lastSeq,
    savedAt: Date.now(), oversLimit: match.oversLimit,
    teams: [match.homeTeamId, match.awayTeamId].map(team => {
      const score = match.innings.find(row => row.battingTeamId === team);
      return score ? { team, runs: score.runs, wickets: score.wickets, legalBalls: score.legalBalls } : { team };
    }),
  };
}

// Store only public score fields. Never persist a whole HTTP response or socket event.
export function saveScorecards(matches: Match[]) {
  if (!matches.length) return;
  try {
    let cards: ReturnType<typeof scorecard>[] = [];
    try {
      const saved = JSON.parse(localStorage.getItem(CACHE_KEY) || "[]");
      if (Array.isArray(saved)) cards = saved.filter(card => card && typeof card.id === "string");
    } catch { /* Replace unreadable snapshots on the next successful update. */ }
    const byId = new Map(cards.map(card => [card.id, card]));
    for (const match of matches) {
      if (!Number.isSafeInteger(match.lastSeq) || !Array.isArray(match.innings)) continue;
      // An older HTTP read may finish after a newer delivery in another tab.
      if ((byId.get(match.id)?.seq ?? -1) <= match.lastSeq) byId.set(match.id, scorecard(match));
    }
    const recent = [...byId.values()].sort((a, b) => b.savedAt - a.savedAt).slice(0, 32);
    localStorage.setItem(CACHE_KEY, JSON.stringify(recent));
  } catch { /* Storage restrictions must not interrupt live play. */ }
}

export async function loadMatches(signal: AbortSignal) {
  const { matches } = await request<{ matches: Match[] }>("/matches", { signal });
  if (!Array.isArray(matches)) throw new Error("Invalid match list");
  const visible = matches.filter(match => match.id !== "demo");
  if (!signal.aborted) saveScorecards(visible);
  return visible;
}
