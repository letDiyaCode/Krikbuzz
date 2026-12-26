"use client";

import Link from "next/link";
import { useState } from "react";
import { useScores, type Board } from "@/lib/use-sportscore";
import { InningsPicks } from "@/components/innings-picks";
import { Standings } from "@/components/standings";
import { Button, Card, EmptyState, ErrorState, Label, Loading } from "@/components/ui";

export default function Leaderboard() {
  const [selected, setSelected] = useState("");
  const [retry, setRetry] = useState(0);
  const board = useScores<Board>("/sportscore", 60000, retry);
  const options = (board.data?.matches ?? []).filter(game => game.status !== "upcoming").map(game => ({
    key: "real:" + game.id, id: game.id, live: game.status === "live" && !board.error, game,
    title: game.teams.map(t => t.name).join(" vs ") + " · " + (game.status === "live" && !board.error ? "Live" :
      game.status === "finished" ? "Completed" : game.label || "Off play") + " · " + new Date(game.time).toLocaleDateString(),
  }));
  const current = options.find(m => m.key === selected) ?? options[0];
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-5 text-heading">Leaderboard</h1>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 p-5 pb-0">
          <Label htmlFor="match">Match</Label>
          <a className="text-sm underline" href="https://sportscore.com/">Powered by SportScore</a>
        </div>
        {(board.error || board.data?.partial) && <ErrorState>
          Some real matches may be unavailable.
          <Button variant="outline" onClick={() => { setRetry(retry + 1); }}>Retry</Button>
        </ErrorState>}
        {!current ? (!board.data && !board.error ? <Loading /> : <EmptyState>No matches yet</EmptyState>) :
          <>
            <div className="grid gap-2 p-5">
              <select id="match" className="input min-w-0 w-full" value={current.key} onChange={event => setSelected(event.target.value)}>
                {options.map(m => <option value={m.key} key={m.key}>{m.title}</option>)}
              </select>
              {current.live && <Link className="back-link" href={`/matches/sportscore/${encodeURIComponent(current.id)}`}>Open match centre →</Link>}
              {current.game && <section aria-label="Match score" className="mt-2 rounded-xl bg-[var(--soft)] p-4">
                <p className="text-sm text-muted">{current.game.competition}</p>
                {current.game.teams.map(team => <div key={team.name} className="mt-2 flex justify-between gap-3 font-bold">
                  <span className="wrap-anywhere">{team.name}</span>
                  <span className="text-right tabular-nums">{team.score || "—"}</span>
                </div>)}
                <p className="mt-3 border-t border-line pt-3 font-semibold text-[var(--accent)]">
                  {current.game.result || current.game.label}
                </p>
              </section>}
            </div>
            <InningsPicks id={current.id} />
            <Standings key={current.key} id={current.id} real completed={current.game.status === "finished"} />
          </>}
      </Card>
    </div>
  );
}
