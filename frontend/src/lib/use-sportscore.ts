import { useEffect, useState } from "react";
import { request } from "./api";

type Team = {
  name: string; score?: string | null;
  innings?: { runs: number | null; wickets: number | null; overs: string | number | null; super_over?: boolean }[];
};
type Game = {
  id: string; competition: string; country?: string; time: string; teams: Team[];
  status: string; label?: string; result?: string;
};
export type Details = {
  inningsTarget?: { team: string; innings: number; baseline: number } | null;
  prediction?: { innings: number; over: number; team: string } | null;
  game: Game; venue?: string; city?: string; updated?: string;
  commentary: {
    inning: number; team: string;
    overs: { over: number; runs: number; balls: { ball: number; runs: number; extra?: string }[] }[];
  }[];
  innings: {
    inning: number; batting_runs?: number; extras?: number;
    batting?: { name: string; runs?: number; balls?: number; dismissal?: string }[];
    bowling?: { name: string; overs?: number | string; wickets?: number; runs?: number }[];
  }[];
};
export type Board = { partial: boolean; matches: Game[] };

export function useScores<T>(path: string | null, interval: number, refresh = 0, transform?: (value: T) => T) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!path) return;
    const url = path;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await request<T>(url, { signal });
        if (!signal.aborted) { setData(transform ? transform(result) : result); setError(""); }
      } catch (e) {
        if (!signal.aborted) setError(e instanceof Error ? e.message : "SportScore unavailable.");
      } finally {
        if (!signal.aborted) timer = setTimeout(load, interval);
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [path, interval, refresh, transform]);
  return { data, error };
}

export function stamp(time: string) {
  return new Date(time).toLocaleString(undefined, {
    day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  });
}

export const labels: Record<string, string> = { live: "Live", inactive: "Off play", finished: "Completed", upcoming: "Upcoming" };

// Only public live scores belong in the offline shell, never the complete response.
export function saveLiveScores(matches: Game[]) {
  const key = "krikbuzz:sportscore:cards:v1";
  const cards = matches.filter(game => game.status === "live").map(game => ({
    id: game.id, title: game.teams.map(t => t.name).join(" vs "), competition: game.competition,
    sportscore: true, savedAt: Date.now(), teams: game.teams.map(t => ({ team: t.name, score: t.score || "—" })),
  }));
  if (!cards.length) return;
  try {
    const previous = JSON.parse(localStorage.getItem(key) || "[]");
    const ids = new Set(cards.map(card => card.id));
    const older = Array.isArray(previous) ? previous.filter(card => card && !ids.has(card.id)) : [];
    localStorage.setItem(key, JSON.stringify([...cards, ...older].slice(0, 32)));
  } catch { /* Private browsing can disable storage. */ }
}
