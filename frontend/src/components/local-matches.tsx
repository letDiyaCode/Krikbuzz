"use client";

import Link from "next/link";
import { useScores } from "@/lib/use-sportscore";
import { statuses, teamName, type Match } from "@/lib/match";
import { Badge, Card, Loading } from "./ui";

export function LocalMatches({ liveOnly = false }: { liveOnly?: boolean }) {
  const { data, error } = useScores<{ matches: Match[] }>("/matches", 30_000);
  const matches = data?.matches.filter(match => match.id !== "demo" &&
    (!liveOnly || match.status === "LIVE"));

  return (
    <section className="grid gap-3 mt-6" aria-labelledby="local-matches-title">
      <h2 id="local-matches-title">Krikbuzz matches</h2>
      {error && <p role="status">{data ? "Showing the last loaded matches. " : ""}{error}</p>}
      {!data && !error && <Loading>Loading Krikbuzz matches…</Loading>}
      {matches?.length ? (
        <div className="grid items-start gap-4 md:grid-cols-2">
          {matches.map(match => (
            <Card key={match.id} className="grid gap-3 p-5 min-w-0 wrap-anywhere">
              <div className="flex items-center justify-between gap-3">
                <Badge tone={match.status === "LIVE" ? "success" : "neutral"}>{statuses[match.status]}</Badge>
                <span className="text-sm text-muted">{match.oversLimit} overs per innings</span>
              </div>
              <h3>{match.title}</h3>
              {[match.homeTeamId, match.awayTeamId].map((team, index) => {
                const score = match.innings[index];
                return (
                  <div className="flex justify-between gap-3" key={team}>
                    <strong>{teamName(team)}</strong>
                    <span className="font-bold tabular-nums">
                      {score ? `${score.runs}/${score.wickets}` : "—"}
                    </span>
                  </div>
                );
              })}
              <Link className="button primary" href={`/matches/${encodeURIComponent(match.id)}`}>
                Match centre <span aria-hidden="true">→</span>
              </Link>
            </Card>
          ))}
        </div>
      ) : data && !error && <p role="status">{liveOnly ? "No Krikbuzz matches are in play." : "No Krikbuzz matches yet."}</p>}
    </section>
  );
}
