"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { labels, saveLiveScores, stamp, useScores, type Board, type Details } from "@/lib/use-sportscore";
import { Badge, Card, Loading } from "./ui";

type Game = Details["game"];

function Scorecard({ game }: { game: Game }) {
  const { data, error } = useScores<Details>("/sportscore/" + game.id, game.status === "live" ? 30000 : 300000);
  if (!data) return error ? <p role="status">{error}</p> : <Loading>Loading scorecard…</Loading>;
  return <div className="grid gap-3">
    {error && <p role="status">Last known scorecard · {error}</p>}
    <p className="text-sm text-muted">{[data.venue, data.city, data.updated && "Updated " + stamp(data.updated)].filter(Boolean).join(" · ")}</p>
    {data.game.teams.map(team => <div key={team.name}>
      <strong>{team.name}</strong>
      {team.innings?.map((row, i) => <p key={i}>
        {row.super_over ? "Super over" : "Innings " + (i + 1)} · {row.runs ?? "—"}/{row.wickets ?? "—"}
        {row.overs != null && " · " + row.overs + " overs"}
      </p>)}
    </div>)}
    {data.innings.map(row => <details key={row.inning}>
      <summary className="cursor-pointer font-bold">Innings {row.inning} · {row.batting_runs ?? "—"} runs · {row.extras ?? "—"} extras</summary>
      {row.batting?.map((b, i) => <div className="flex justify-between gap-2 border-b border-line py-2" key={i}>
        <span>{b.name}<small className="block text-muted">{b.dismissal}</small></span>
        <strong className="whitespace-nowrap">{b.runs ?? "—"} ({b.balls ?? "—"})</strong>
      </div>)}
      {!!row.bowling?.length && <strong className="block mt-3">Bowling</strong>}
      {row.bowling?.map((b, i) => <div key={i} className="flex justify-between gap-2 py-1">
        <span>{b.name}</span><span>{b.wickets ?? "—"}/{b.runs ?? "—"} · {b.overs ?? "—"} ov</span>
      </div>)}
    </details>)}
    {!data.innings.length && <p>Player scorecard unavailable.</p>}
    {data.commentary.map(row => <details key={row.inning}>
      <summary className="cursor-pointer font-bold">Ball by ball · {row.team} · Innings {row.inning}</summary>
      {row.overs.map(over => <div key={over.over} className="py-2 border-b border-line">
        <strong>Over {over.over} · {over.runs} runs</strong>
        <ol className="flex flex-wrap gap-2 mt-2">
          {over.balls.map((ball, index) => <li key={index} className="rounded border border-line px-2 py-1">
            <span className="sr-only">Ball {ball.ball} · </span>{ball.runs} {ball.extra}
          </li>)}
        </ol>
      </div>)}
    </details>)}
    {!data.commentary.length && <p className="text-sm text-muted">Ball-by-ball commentary unavailable.</p>}
  </div>;
}

const formats = ["All", "T20", "ODI", "Test"] as const;
export type Format = typeof formats[number];

// SportScore fixture lists expose competition names, not a reliable overs limit.
function matchFormat(competition: string): Format | undefined {
  if (/\b(?:T20I?s?|WT20I?|Twenty20|Big Bash League|Super Smash|Indian Premier League|IPL|Pakistan Super League|Caribbean Premier League|Afghanistan Premier League|SA20|ILT20)\b/i.test(competition)) return "T20";
  if (/\b(?:W?ODIs?|One[ -]Day Internationals?)\b/i.test(competition)) return "ODI";
  if (/\bTests?\b/i.test(competition)) return "Test";
}

export function SportScore({ filter, livePage, refresh, format, onFormat }: {
  filter: string; livePage: boolean; refresh: number; format: Format; onFormat: (value: Format) => void;
}) {
  const { data, error } = useScores<Board>("/sportscore", 60000, refresh);
  useEffect(() => { if (data) saveLiveScores(data.matches); }, [data]);
  const [open, setOpen] = useState("");
  const live = filter === "Live";
  const available = data?.matches.filter(game => {
    if (live && error && game.status === "live") return false;
    if (livePage) return game.status === "live" || game.status === "finished";
    return filter === "All" || labels[game.status] === filter;
  });
  const inFormat = (choice: Format) => available?.filter(game =>
    choice === "All" || matchFormat(game.competition) === choice);
  const selected = inFormat(format);
  const active = selected?.filter(game => game.status === "live");
  const completed = selected?.filter(game => game.status === "finished");
  const matches = live && error ? undefined : selected;


  const renderCard = (game: Game) => (
    <Card key={game.id} className="grid gap-3 p-5 min-w-0 wrap-anywhere">
        <div className="flex items-center flex-wrap gap-2">
          <Badge tone={game.status === "live" && !error ? "success" : "neutral"}>
            {error ? "Last known" : labels[game.status] ?? game.status}
          </Badge>
          <strong>{game.competition}</strong>
        </div>
        <small className="text-muted">{[game.country, (game.status === "live" ? "Started " : "") + stamp(game.time)].filter(Boolean).join(" · ")}</small>
        {game.teams.map(t => <div className="flex justify-between gap-3" key={t.name}>
          <strong>{t.name}</strong><span className="text-right font-bold tabular-nums">{t.score}
            {t.innings?.length === 1 && t.innings[0].overs != null && <small className="text-muted"> · {t.innings[0].overs} ov</small>}
          </span>
        </div>)}
        <p className="text-sm text-muted">{game.result || game.label}</p>
        {game.status === "live" && !error && <Link className="button primary" prefetch={false} href={`/matches/sportscore/${encodeURIComponent(game.id)}`}>
          Match centre <span aria-hidden="true">→</span>
        </Link>}
        <button className="button button-outline" aria-expanded={open === game.id}
          onClick={() => setOpen(open === game.id ? "" : game.id)}>
          {open === game.id ? "Close details" : "Match details & scorecard"}
        </button>
        {open === game.id && <Scorecard game={game} />}
    </Card>
  );

  const cards = (matches: Game[]) => (
    <div className="grid items-start gap-4 md:grid-cols-2">
      {matches.map(renderCard)}
    </div>
  );

  return <section className={livePage ? "grid gap-4 mt-6" : "grid gap-3 mt-3"} aria-label="SportScore cricket">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div role="group" aria-label="Cricket format" className="format-options">
        {formats.map(choice => <button type="button" key={choice} aria-pressed={format === choice}
          onClick={() => { onFormat(choice); setOpen(""); }}>
          {choice}<span>{inFormat(choice)?.length ?? "–"}</span>
        </button>)}
      </div>
      <a className="underline text-sm" href="https://sportscore.com/" title="Sports data by SportScore">Powered by SportScore</a>
    </div>
    {!livePage && !live && <p className="text-muted text-sm">Fixtures from yesterday through tomorrow (UTC). Times shown in your timezone.</p>}
    {error && <p role="status">{data && !live ? "Showing last known scores. " : ""}{error}</p>}
    {data?.partial && <p role="status">Some SportScore matches could not be loaded.</p>}
    {!data && !error && <Loading>Loading SportScore…</Loading>}
    {livePage && active && completed && <>
      <h2 className="text-lg font-bold">In play now</h2>
      {active.length > 0 ? cards(active) : !error && !data?.partial &&
        <p role="status" className="text-muted">No matches in play right now.</p>}
      <h2 className="text-lg font-bold mt-3">Recent results</h2>
      {completed.length > 0 ? cards(completed) : !error && !data?.partial &&
        <p className="text-muted">No recent results for this format.</p>}
    </>}
    {!livePage && matches && (matches.length > 0 ? cards([
      ...matches.filter(game => game.status === "live"),
      ...matches.filter(game => game.status !== "live"),
    ]) : !data?.partial &&
      <p role="status">{live ? "No matches in play right now." : "No SportScore matches in this view."}</p>)}
  </section>;
}
