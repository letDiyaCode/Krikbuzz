"use client";

import { useEffect, useState } from "react";
import { request } from "@/lib/api";
import { teamName, type Match } from "@/lib/match";
import { Button, Card } from "./ui";

type Summary = {
  cycle: number; number: number; battingTeamId: string; runs: number; wickets: number;
  status: "pending" | "ready" | "unavailable";
  source: "gemini" | "scorecard" | null;
  highlights: { category: string; text: string }[];
};

export function InningsHighlights({ match }: { match: Match }) {
  const [rows, setRows] = useState<Summary[]>([]);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const { id, currentCycle, currentInnings, status } = match;

  useEffect(() => {
    if (currentCycle === 1 && currentInnings === 1 && status !== "COMPLETED") return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const { summaries } = await request<{ summaries: Summary[] }>(
          `/matches/${encodeURIComponent(id)}/summaries`, { signal });
        if (signal.aborted) return;
        setFailed(false);
        setRows(summaries);
        if (summaries.some(row => row.status === "pending")) timer = setTimeout(load, 4000);
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [id, currentCycle, currentInnings, status, retry]);

  if (!rows.length && !failed) return null;
  return <Card className="innings-highlights" aria-label="Innings highlights">
    <h2>Innings highlights</h2>
    {failed && <p>Highlights unavailable. <Button variant="outline" onClick={() => setRetry(n => n + 1)}>Retry</Button></p>}
    {rows.map(row => <details key={`${row.cycle}-${row.number}`}>
      <summary>
        {teamName(row.battingTeamId)} {row.runs}/{row.wickets} · Match {row.cycle}, innings {row.number}
        <span className="hint">{row.status === "pending" ? "Preparing highlights…" :
          row.status === "unavailable" ? "Incomplete scorecard" :
          row.source === "gemini" ? "AI highlights" : "Scorecard highlights"}</span>
      </summary>
      {row.status === "ready" && <ul>{row.highlights.map(({ category, text }) =>
        <li key={category}><strong>{teamName(category)}</strong> {text}</li>)}</ul>}
    </details>)}
  </Card>;
}
