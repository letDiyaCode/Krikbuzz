import type { createSportScore } from "./client.js";

type Game = Awaited<ReturnType<ReturnType<typeof createSportScore>["scorecard"]>>["game"];

function batting(game: Game) {
  const side = game.label?.match(/\((home|away)\)/i)?.[1].toLowerCase();
  return side ? game.teams[side === "home" ? 0 : 1] : undefined;
}

export function inningsTarget(game: Game) {
  const team = batting(game);
  const score = team?.innings?.at(-1);
  if (game.status !== "live" || game.result || !team?.innings || !score || score.super_over ||
      score.runs == null || !Number.isSafeInteger(score.runs) || score.runs < 0 ||
      score.wickets == null || score.wickets >= 10 || score.wickets < 0) return null;
  return { team: team.name, innings: team.innings.length, baseline: score.runs };
}

export function currentTarget(data: { game: Game; updated?: string | null }, now = Date.now()) {
  const age = now - Date.parse(data.updated ?? "");
  return age >= -5000 && age <= 90000 ? inningsTarget(data.game) : null;
}

export function inningsResult(game: Game, pick: { team: string; innings: number; baseline: number; choice: number }) {
  const scores = game.teams.find(team => team.name === pick.team)?.innings;
  const score = scores?.[pick.innings - 1];
  if (!scores || !score || score.super_over || score.runs == null || !Number.isSafeInteger(score.runs) ||
      score.runs < pick.baseline) return null;
  const current = batting(game);
  const ended = game.status === "finished" || /^innings break$/i.test(game.label ?? "") || score.wickets === 10 || scores.length > pick.innings ||
    (game.status === "live" && current && current.name !== pick.team);
  if (!ended) return null;
  const added = score.runs - pick.baseline;
  const actual = added < 10 ? 0 : added < 30 ? 1 : 2;
  return { finalRuns: score.runs, points: actual === pick.choice ? 10 : Math.abs(actual - pick.choice) === 1 ? 3 : 0 };
}
