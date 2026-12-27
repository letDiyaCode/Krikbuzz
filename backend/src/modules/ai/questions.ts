import { getPrisma } from "../../database/prisma.js";
import { runRate } from "../../engine/scoring.js";
import { ApiError } from "../../errors/ApiError.js";
import { choose } from "./gemini.js";

const unavailable = "That information is unavailable for this match.";

function runTotal(value: number) {
  return `${value} ${value === 1 ? "run" : "runs"}`;
}

function parseQuestion(question: string) {
  const text = question.toLowerCase().replace(/\s+/g, " ").replace(/[?.!]$/, "").trim();
  const scope = text.match(/ in (?:the )?(first|1st|second|2nd|current) innings$/);
  const innings = scope?.[1] === "current" || !scope ? undefined : /first|1st/.test(scope[1]) ? 1 : 2;
  const query = scope ? text.slice(0, scope.index) : text;
  if (/^(?:who (?:is|was) (?:the )?(?:current )?(?:top|highest) (?:run )?scorer|who (?:has )?scored (?:the )?most runs|top scorer)$/.test(query)) {
    return { innings, stat: "top" };
  }
  if (/^(?:how many wickets(?: (?:have fallen|fell|lost|down))?|wickets)$/.test(query)) {
    return { innings, stat: "wickets" };
  }
  if (/^(?:what(?: is|'s) (?:the )?)?(?:current )?run rate$/.test(query)) {
    return { innings, stat: "rate" };
  }
  if (/^(?:what(?: is|'s) (?:the )?)?(?:current )?score$/.test(query)) return { innings, stat: "score" };
  const batter = query.match(/^how many runs (?:has|did) (?:batter )?([\w-]+:\d+) (?:score|scored)$/);
  if (batter) return { innings, stat: "batter", player: batter[1] };
}

export async function answerQuestion(matchId: string, question: string) {
  const intent = parseQuestion(question);
  const facts = await getPrisma().$transaction(async tx => {
    const match = await tx.match.findUnique({
      where: { id: matchId }, select: { currentCycle: true, currentInnings: true },
    });
    if (!match) throw new ApiError(404, "MATCH_NOT_FOUND", "Match not found.");
    if (!intent) return;
    const number = intent.innings ?? match.currentInnings;
    const innings = await tx.innings.findUnique({
      where: { matchId_cycle_number: { matchId, cycle: match.currentCycle, number } },
      select: { id: true, runs: true, wickets: true, legalBalls: true, status: true },
    });
    if (!innings || innings.status === "PENDING") return;
    const { runs, wickets, legalBalls } = innings;
    const label = `Innings ${number}`;
    switch (intent.stat) {
      case "score": return [`${label}: ${runs}/${wickets}.`, `${label}: ${runTotal(runs)} for ${wickets} ${wickets === 1 ? "wicket" : "wickets"}.`];
      case "wickets": return [`${label}: ${wickets} ${wickets === 1 ? "wicket" : "wickets"} down.`, `${label}: wickets lost so far — ${wickets}.`];
      case "rate": {
        if (!legalBalls) return;
        const rate = runRate(innings).toFixed(2);
        return [`${label}: ${rate} runs per over.`, `${label}: the run rate is ${rate} runs per over.`];
      }
    }
    const totals = await tx.ball.groupBy({
      by: ["strikerId"], where: { inningsId: innings.id }, _sum: { batRuns: true },
      orderBy: [{ _sum: { batRuns: "desc" } }, { strikerId: "asc" }],
    });
    if (!totals.length) return;
    if (intent.stat === "batter") {
      const row = totals.find(t => t.strikerId.toLowerCase() === intent.player);
      if (row?._sum.batRuns == null) return;
      return [`${label}: ${row.strikerId} scored ${runTotal(row._sum.batRuns)}.`,
        `${label}: ${runTotal(row._sum.batRuns)} for ${row.strikerId}.`];
    }
    const best = totals[0]._sum.batRuns;
    if (best === null) return;
    const names = totals.filter(t => t._sum.batRuns === best).map(t => t.strikerId).join(", ");
    return [`${label}: top score of ${runTotal(best)} by ${names}.`, `${label}: ${names} — highest score, ${runTotal(best)}.`];
  }, { isolationLevel: "RepeatableRead" });

  if (!facts) return unavailable;
  // The model can choose phrasing only. No raw question or invented values reach the answer.
  return choose("Choose the clearest cricket answer from the verified alternatives.", facts, facts, "askAi",)
    .catch(() => facts[0]);
}
