"use client";

import { useEffect, useState } from "react";
import { request } from "@/lib/api";
import { useSession } from "./session";
import { Button, EmptyState, ErrorState, Loading } from "./ui";

type Ranking = { rank: number; userId: string; name: string; points: number };

export function Standings({ id, revision, real = false, completed = false }: {
  id: string; revision?: string; real?: boolean; completed?: boolean;
 }) {
  const { session } = useSession();
  const [rows, setRows] = useState<Ranking[]>();
  const [waiting, setWaiting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await request<{ leaderboard: Ranking[]; waiting?: boolean }>(
          `/${real ? "sportscore" : "matches"}/${encodeURIComponent(id)}/leaderboard`, { signal });
        if (!signal.aborted) {
          setWaiting(!!result.waiting);
          setRows(result.leaderboard);
          setFailed(false);
        }
      } catch {
        if (!signal.aborted) setFailed(true);
      }
      if (!signal.aborted && !revision) timer = setTimeout(load, 15_000);
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [id, revision, retry, real]);

  const empty = waiting ? "Picks received. Waiting for verified results."
    : completed ? "No fans submitted predictions for this match before it ended."
    : real ? "No verified prediction scores yet" : "No scored predictions yet";
  return (
    <div className="standings">
      {real && <h2 className="mb-2 font-bold">Fan prediction rankings</h2>}
      {(!completed || !!rows?.length) && <p className="hint">Exact pick +10 · Adjacent pick +3 · Other picks 0</p>}
      {waiting && !!rows?.length && <p className="hint">Unverified overs are excluded until SportScore confirms the totals.</p>}
      {failed ? <ErrorState>Standings unavailable <Button variant="outline" onClick={() => setRetry(retry + 1)}>Retry</Button></ErrorState>
        : !rows ? <Loading /> : !rows.length ? <EmptyState>{empty}</EmptyState>
        : <table>
          <caption className="sr-only">Prediction leaderboard</caption>
          <thead><tr><th>Rank</th><th>Fan</th><th>Points</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.userId} className={session?.user.id === row.userId ? "own-score" : ""}>
            <td>{row.rank}</td><td>{row.name}{session?.user.id === row.userId && " (you)"}</td><td>{row.points}</td>
          </tr>)}</tbody>
        </table>}
    </div>
  );
}
