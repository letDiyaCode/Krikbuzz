"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { request } from "@/lib/api";
import { Icon } from "./icons";
import { useSession } from "./session";
import { Badge, Button, Card, Divider, EmptyState, ErrorState, Loading } from "./ui";

const statuses = {
  LIVE: "Live", SCHEDULED: "Upcoming", COMPLETED: "Completed", ABANDONED: "Abandoned",
};

type Match = {
  id: string;
  title: string;
  status: keyof typeof statuses;
  homeTeamId: string;
  awayTeamId: string;
  currentInnings: number;
  oversLimit: number;
  innings: { battingTeamId: string; runs: number; wickets: number; legalBalls: number }[];
};

export function DashboardHero({ children }: { children: ReactNode }) {
  const { session, open } = useSession();
  return (
    <section className="hero" aria-labelledby="hero-title">
      {children}
      <div className="hero-copy">
        <div className="eyebrow"><span aria-hidden="true" />Cricket dashboard</div>
        <h1 id="hero-title" className="display">Match centre</h1>
        <p>{session ? `Welcome, ${session.user.name}. ` : ""}Check the latest scores and follow your favourite teams.</p>
        <div className="hero-actions">
          <a className="button secondary" href="#matches">View matches <Icon name="down" /></a>
          {!session && <Button variant="outline" onClick={() => open("signup")}>Create account</Button>}
        </div>
      </div>
    </section>
  );
}

function Team({ match, team }: { match: Match; team: string }) {
  const score = match.innings.find(row => row.battingTeamId === team);
  const name = team.replace(/[_-]/g, " ");
  return (
    <div className="team">
      <span aria-hidden="true" className="crest">{name.slice(0, 2)}</span>
      <strong className="capitalize wrap-anywhere">{name}</strong>
      {score ? <span className="team-score">{score.runs}/{score.wickets}
        <small>{Math.floor(score.legalBalls / 6)}.{score.legalBalls % 6} ov</small>
      </span> : <span className="ml-auto text-sm text-muted">{match.status === "LIVE" ? "Yet to bat" : "—"}</span>}
    </div>
  );
}

function Summary({ match, expanded }: { match: Match; expanded: boolean }) {
  const current = match.innings[match.currentInnings - 1];
  return (
    <Card className="match-card">
      <div className="match-title">
        <Badge tone={match.status === "LIVE" ? "success" : match.status === "SCHEDULED" ? "warning" : "neutral"}>
          {statuses[match.status]}
        </Badge>
        <h3>{match.title}</h3>
        <span className="text-sm text-muted">{match.oversLimit} overs</span>
      </div>
      <Divider />
      <div className="match-content">
        <Team team={match.homeTeamId} match={match} />
        <Team team={match.awayTeamId} match={match} />
        {!expanded && <Link className="button primary" href={`/matches/${encodeURIComponent(match.id)}`}>
          Match summary <span aria-hidden="true">→</span>
        </Link>}
      </div>
      {expanded && current && (
        <p className="match-detail">
          Innings {match.currentInnings} · {current.legalBalls} legal balls
          {current.legalBalls > 0 && ` · Run rate ${(current.runs * 6 / current.legalBalls).toFixed(2)}`}
          {match.currentInnings === 2 && match.innings[0] && ` · Target ${match.innings[0].runs + 1}`}
        </p>
      )}
    </Card>
  );
}

export function MatchList({ liveOnly, matchId }: { liveOnly?: boolean; matchId?: string }) {
  const [matches, setMatches] = useState<Match[]>();
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(true);
  const [filter, setFilter] = useState("All");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const data = await request<{ matches: Match[] }>("/matches", { signal });
        if (!Array.isArray(data.matches)) throw new Error("Invalid match list");
        if (signal.aborted) return;
        setMatches(data.matches);
        setFailed(false);
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        if (!signal.aborted) {
          setBusy(false);
          timer = setTimeout(load, 15_000);
        }
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [refresh]);

  const dashboard = !liveOnly && !matchId;
  const visible = matches?.filter(match => {
    if (matchId) return match.id === matchId;
    if (liveOnly) return match.status === "LIVE";
    return filter === "All" || statuses[match.status] === filter;
  });
  const Heading = dashboard ? "h2" : "h1";
  return (
    <section id="matches" tabIndex={-1} className={dashboard ? "dashboard-list" : ""} aria-labelledby="matches-title">
      {matchId && <Link className="back-link" href="/">← All matches</Link>}
      <div className="system-heading">
        <div className="flex items-center justify-between gap-3">
          <Heading id="matches-title">{matchId ? "Match summary" : liveOnly ? "Live matches" : "Matches"}</Heading>
          <button className="refresh" disabled={busy} aria-label="Refresh matches" onClick={() => {
            setBusy(true);
            setRefresh(value => value + 1);
          }}><Icon name="reset" /></button>
        </div>
        {dashboard && <div role="group" className="switcher" aria-label="Match status">
          {["All", "Live", "Upcoming", "Completed"].map(label => (
            <button key={label} aria-pressed={filter === label} onClick={() => setFilter(label)}>{label}</button>
          ))}
        </div>}
      </div>
      {failed && <Card className="retry">
        <ErrorState>{matches ? "Scores may be out of date." : "Could not load matches."}</ErrorState>
        <Button variant="outline" disabled={busy} onClick={() => {
          setBusy(true);
          setRefresh(value => value + 1);
        }}>Retry</Button>
      </Card>}
      {!matches && !failed && <Loading>Loading matches…</Loading>}
      {visible?.length === 0 && !failed && <Card className="p-6">
        <EmptyState>{matchId ? "Match not found" : "No matches to show"}</EmptyState>
      </Card>}
      <div className="grid gap-4">
        {visible?.map(match => <Summary match={match} expanded={!!matchId} key={match.id} />)}
      </div>
    </section>
  );
}
