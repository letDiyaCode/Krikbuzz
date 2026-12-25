"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { request } from "@/lib/api";
import type { Match } from "@/lib/match";
import { Standings } from "@/components/standings";
import { Button, Card, EmptyState, ErrorState, Label, Loading } from "@/components/ui";

export default function Leaderboard() {
  const [matches, setMatches] = useState<Match[]>();
  const [selected, setSelected] = useState("");
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    request<{ matches: Match[] }>("/matches", { signal })
      .then(data => { if (!signal.aborted) setMatches(data.matches); })
      .catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [retry]);
  const id = selected || matches?.[0]?.id;
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-5 text-heading">Leaderboard</h1>
      <Card>
        {failed ? <ErrorState>Could not load matches
          <Button variant="outline" onClick={() => { setFailed(false); setRetry(retry + 1); }}>Retry</Button>
        </ErrorState> : !matches ? <Loading /> : !id ? <EmptyState>No matches yet</EmptyState> :
          <>
            <div className="grid gap-2 p-5 pb-0">
              <Label htmlFor="match">Match</Label>
              <select id="match" className="input" value={id} onChange={event => setSelected(event.target.value)}>
                {matches.map(m => <option value={m.id} key={m.id}>{m.title}</option>)}
              </select>
              <Link className="back-link" href={`/matches/${encodeURIComponent(id)}`}>Open match centre →</Link>
            </div>
            <Standings key={id} id={id} />
          </>}
      </Card>
    </div>
  );
}
