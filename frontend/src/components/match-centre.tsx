"use client";

import Link from "next/link";
import { useState } from "react";
import { overs, statuses, teamName, type Ball, type Match } from "@/lib/match";
import { useOffline } from "./pwa";
import { useLiveMatch } from "@/lib/use-live-match";
import { FanPanels } from "./fan-panels";
import { InningsHighlights } from "./innings-highlights";
import { Predictions } from "./predictions";
import { WicketAlerts } from "./wicket-alerts";
import { SpokenCommentary } from "./spoken-commentary";
import { AdminSimulation } from "./admin-controls";
import { Icon } from "./icons";
import { Badge, Button, Card, Divider, EmptyState, ErrorState, Loading } from "./ui";

function result(match: Match) {
  const [first, second] = match.innings;
  if (match.status === "COMPLETED" && first && second) {
    if (first.runs === second.runs) return "Match tied";
    return teamName(first.runs > second.runs ? first.battingTeamId : second.battingTeamId) + " won";
  }
  if (match.status !== "LIVE") return statuses[match.status];
  if (!second) return "First innings";
  const runs = first.runs + 1 - second.runs;
  const left = match.oversLimit * 6 - second.legalBalls;
  return `${teamName(second.battingTeamId)} need ${runs} from ${left} ${left === 1 ? "ball" : "balls"}`;
}

function Scoreboard({ match, stale }: { match: Match; stale: boolean }) {
  const [first, second] = match.innings;
  const current = second ?? first;
  const rate = current?.legalBalls ? (current.runs * 6 / current.legalBalls).toFixed(2) : "—";
  return (
    <section className="scoreboard" aria-label="Scoreboard">
      <div className="board-header">
        <span className="eyebrow"><span aria-hidden="true" />{stale ? "Last known score" : statuses[match.status]}</span>
        <span>{match.oversLimit} overs per side</span>
      </div>
      <div className="board-teams" aria-live="polite" aria-atomic="true">
        {[match.homeTeamId, match.awayTeamId].map((team, index) => {
          const score = match.innings[index];
          return (
            <div className="team" key={team}>
              <span aria-hidden="true" className="crest">{team.slice(0, 2)}</span>
              <div className="min-w-0">
                <strong className="wrap-anywhere">{teamName(team)}</strong>
                {match.status === "LIVE" && <small>{match.currentInnings === index + 1 ? "Batting" : "Bowling"}</small>}
              </div>
              {score ? <div className="board-score">
                {score.runs}/{score.wickets}<small>{overs(score.legalBalls)} overs</small>
              </div> : <span className="ml-auto text-sm">{match.status === "LIVE" ? "Yet to bat" : "—"}</span>}
            </div>
          );
        })}
      </div>
      <div className="board-footer">
        <strong>{result(match)}</strong>
        <span>Run rate <b>{rate}</b></span>
        {second && <span>Target <b>{first.runs + 1}</b></span>}
      </div>
    </section>
  );
}

function outcome({ delivery: d }: Ball) {
  if (d.dismissal) return "W";
  if (d.wides) return d.wides + "wd";
  if (d.noBalls) return d.totalRuns + "nb";
  if (d.byes) return d.byes + "b";
  if (d.legByes) return d.legByes + "lb";
  return String(d.batRuns);
}

function describe(ball: Ball) {
  const d = ball.delivery;
  const parts = [];
  if (d.dismissal) parts.push(d.dismissal.replaceAll("_", " ").toLowerCase());
  if (d.batRuns) parts.push(d.batRuns === 6 ? "Six" : d.batRuns === 4 ? "Four" : `${d.batRuns} off the bat`);
  for (const [count, name] of [[d.wides, "wide"], [d.noBalls, "no-ball"], [d.byes, "bye"], [d.legByes, "leg bye"]] as const) {
    if (count) parts.push(`${count} ${name}${count > 1 ? "s" : ""}`);
  }
  return parts.join(" · ") || "Dot ball";
}

function Marker({ ball }: { ball: Ball }) {
  const label = outcome(ball);
  const style = label === "W" ? "wicket" : label === "6" ? "six" : label === "4" ? "four" : "";
  return <span className={`marker ${style}`} aria-label={describe(ball)} role="img">{label}</span>;
}

function player(id: string) {
  return teamName(id.replace(/:(\d+)$/, " $1"));
}

function Feed({ feed }: { feed: Ball[] }) {
  const [paused, setPaused] = useState<Ball[] | null>(null);
  const [count, setCount] = useState(12);
  const rows = paused ?? feed;
  return (
    <Card className="ball-feed">
      <div className="feed-heading">
        <h2><Icon name="live" />Ball by ball</h2>
        <Button variant="outline" disabled={!rows.length} onClick={() => setPaused(paused ? null : feed)}>
          {paused ? "Resume" : "Pause feed"}
        </Button>
      </div>
      {paused && <p className="pause-note" role="status">Feed paused. The score is still updating.</p>}
      <Divider />
      {!rows.length && <EmptyState>Waiting for the first ball</EmptyState>}
      <ol>
        {rows.slice(0, count).map(ball => {
          const { delivery, scoreAfter } = ball;
          const before = scoreAfter.legalBalls - Number(delivery.legal);
          const position = `${ball.over - 1}.${before % 6 + 1}`;
          return (
            <li className="delivery" key={ball.seq} data-seq={ball.seq}>
              <div className="position">{position}<small>Inn {ball.innings}</small></div>
              <Marker ball={ball} />
              <div className="wrap-anywhere">
                <strong>{player(delivery.bowlerId)} to {player(delivery.strikerId)}</strong>
                <p>{ball.commentary || describe(ball)}</p>
              </div>
              <strong className="after-score">{scoreAfter.runs}/{scoreAfter.wickets}</strong>
            </li>
          );
        })}
      </ol>
      {count < rows.length && <Button variant="outline" className="mx-auto my-4" onClick={() => setCount(count + 12)}>
        Show older balls
      </Button>}
    </Card>
  );
}

function Overs({ feed }: { feed: Ball[] }) {
  const groups = new Map<string, Ball[]>();
  for (const ball of feed) {
    const key = `${ball.innings}-${ball.over}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.unshift(ball);
  }
  return (
    <Card className="overs-card">
      <h2><Icon name="layers" />Recent overs</h2>
      {Array.from(groups.values()).slice(0, 5).map(balls => {
        const [first] = balls;
        const partial = first.delivery.deliveryInOver > 1;
        const runs = balls.reduce((sum, b) => sum + b.delivery.totalRuns, 0);
        return (
          <div className="over-row" key={first.seq}>
            <div className="flex flex-wrap justify-between gap-2">
              <strong>Over {first.over} <small>· Inn {first.innings}</small></strong>
              <span>{partial ? "Partial over" : `${runs} ${runs === 1 ? "run" : "runs"}`}</span>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {balls.map(ball => <Marker key={ball.seq} ball={ball} />)}
            </div>
          </div>
        );
      })}
      {!feed.length && <EmptyState>No deliveries yet</EmptyState>}
    </Card>
  );
}

export function MatchCentre({ id }: { id: string }) {
  const { snapshot, connection: socketState, retry, chat } = useLiveMatch(id);
  const connection = useOffline() ? "Offline" : socketState;
  return (
    <div className="centre">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link className="back-link" href="/">← All matches</Link>
        {snapshot && <SpokenCommentary feed={snapshot.feed} />}
      </div>
      <div className="centre-heading">
        <h1>{snapshot?.match.title ?? "Match centre"}</h1>
        {connection !== "Not found" && <Badge tone={connection === "Connected" ? "success" : "warning"}>
          {connection}
        </Badge>}
      </div>
      {connection === "Not found" && <Card><EmptyState>Match not found</EmptyState></Card>}
      {connection === "Connecting" && <Loading>Loading match…</Loading>}
      {connection === "Reconnecting" && <Card className="retry">
        <ErrorState>{snapshot ? "Connection lost. Scores may be out of date." : "Could not load the match."}</ErrorState>
        <Button variant="outline" onClick={retry}>Retry now</Button>
      </Card>}
      {snapshot && <>
        <Scoreboard match={snapshot.match} stale={connection !== "Connected"} />
        <AdminSimulation matchId={id} connected={connection === "Connected"} />
        <WicketAlerts matchId={id} />
        <Predictions match={snapshot.match} latest={snapshot.feed[0]} connected={connection === "Connected"} />
        <InningsHighlights key={id} match={snapshot.match} />
        <FanPanels match={snapshot.match} chat={chat} connected={connection === "Connected"}
          overs={<Overs feed={snapshot.feed} />}>
          <Feed key={snapshot.match.currentCycle} feed={snapshot.feed} />
        </FanPanels>
      </>}
    </div>
  );
}
