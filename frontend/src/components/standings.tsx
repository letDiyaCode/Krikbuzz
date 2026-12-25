"use client";

import { useEffect, useState } from "react";
import { request } from "@/lib/api";
import { useSession } from "./session";
import { Button, EmptyState, ErrorState, Loading } from "./ui";

type Ranking = { rank: number; userId: string; name: string; points: number };

export function Standings({ id, revision }: { id: string; revision?: string }) {
  const { session } = useSession();
  const [rows, setRows] = useState<Ranking[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await request<{ leaderboard: Ranking[] }>(
          `/matches/${encodeURIComponent(id)}/leaderboard`, { signal });
        if (!signal.aborted) {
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
  }, [id, revision, retry]);

  return (
    <div className="standings">
      <p className="hint">Exact pick +10 · Adjacent pick +3 · Other picks 0</p>
      {failed ? <ErrorState>Standings unavailable <Button variant="outline" onClick={() => setRetry(retry + 1)}>Retry</Button></ErrorState>
        : !rows ? <Loading /> : !rows.length ? <EmptyState>No scored predictions yet</EmptyState>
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
