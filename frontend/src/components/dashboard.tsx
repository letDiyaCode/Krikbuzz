"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { useOffline } from "./pwa";
import { loadMatches } from "@/lib/scorecards";
import { Icon } from "./icons";
import { useSession } from "./session";
import { Badge, Button, Card, Divider, EmptyState, ErrorState, Loading } from "./ui";

import { statuses, type Match } from "@/lib/match";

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

function Summary({ match, stale }: { match: Match; stale: boolean }) {
  return (
    <Card className="match-card">
      <div className="match-title">
        <Badge tone={stale ? "warning" : match.status === "LIVE" ? "success" : match.status === "SCHEDULED" ? "warning" : "neutral"}>
          {stale ? "Last known" : statuses[match.status]}
        </Badge>
        <h3>{match.title}</h3>
        <span className="text-sm text-muted">{match.oversLimit} overs</span>
      </div>
      <Divider />
      <div className="match-content">
        <Team team={match.homeTeamId} match={match} />
        <Team team={match.awayTeamId} match={match} />
        <Link className="button primary" href={`/matches/${encodeURIComponent(match.id)}`}>
          Match centre <span aria-hidden="true">→</span>
        </Link>
      </div>
    </Card>
  );
}

export function MatchList({ liveOnly }: { liveOnly?: boolean }) {
  const offline = useOffline();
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
        const data = await loadMatches(signal);
        if (signal.aborted) return;
        setMatches(data);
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
    const resume = () => setRefresh(value => value + 1);
    window.addEventListener("online", resume);
    return () => {
      window.removeEventListener("online", resume);
      controller.abort();
      clearTimeout(timer);
    };
  }, [refresh]);

  const dashboard = !liveOnly;
  const visible = matches?.filter(match => {
    if (liveOnly) return match.status === "LIVE";
    return filter === "All" || statuses[match.status] === filter;
  });
  const Heading = dashboard ? "h2" : "h1";
  return (
    <section id="matches" tabIndex={-1} className={dashboard ? "dashboard-list" : ""} aria-labelledby="matches-title">
      <div className="system-heading">
        <div className="flex items-center justify-between gap-3">
          <Heading id="matches-title">{liveOnly ? "Live matches" : "Matches"}</Heading>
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
        <EmptyState>No matches to show</EmptyState>
      </Card>}
      <div className="grid gap-4">
        {visible?.map(match => <Summary stale={offline || failed} match={match} key={match.id} />)}
      </div>
    </section>
  );
}
