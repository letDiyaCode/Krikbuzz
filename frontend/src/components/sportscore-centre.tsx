"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { labels, saveLiveScores, stamp, useScores, type Board, type Details } from "@/lib/use-sportscore";
import { createTracker, scoreUpdates, type CentreData } from "@/lib/score-updates";
import { useChat } from "@/lib/use-chat";
import { InningsPicks } from "./innings-picks";
import { SportScorePick } from "./predictions";
import { FanPanels } from "./fan-panels";
import { Icon } from "./icons";
import { SpokenCommentary } from "./spoken-commentary";
import { Button, Card, Divider, EmptyState, Loading } from "./ui";

function Players({ innings }: Pick<Details, "innings">) {
  const [choice, setChoice] = useState<number>();
  const row = innings.find(item => item.inning === choice) ?? innings.at(-1);
  return <Card className="grid min-w-0 gap-4 p-5">
    <h2>Scorecard</h2>
    {!row ? <p className="text-muted">Player scorecard unavailable.</p> : <>
      <div className="switcher flex-wrap" role="group" aria-label="Select innings">
        {innings.map(item => <button key={item.inning} aria-pressed={item === row}
          onClick={() => setChoice(item.inning)}>Innings {item.inning}</button>)}
      </div>
      <p className="font-bold">{row.batting_runs ?? "—"} runs · {row.extras ?? "—"} extras</p>
      {!!row.batting?.length && <table className="w-full text-right text-sm">
        <thead><tr><th className="text-left">Batting</th><th>Runs</th><th>Balls</th></tr></thead>
        <tbody>{row.batting.map((player, i) => <tr key={i} className="border-t border-line">
          <td className="py-3 pr-2 text-left wrap-anywhere">{player.name}
            <small className="block text-muted">{player.dismissal}</small>
          </td>
          <td className="font-bold">{player.runs ?? "—"}</td><td>{player.balls ?? "—"}</td>
        </tr>)}</tbody>
      </table>}
      {!!row.bowling?.length && <table className="w-full text-right text-sm">
        <thead><tr><th className="text-left">Bowling</th><th>Overs</th><th>Runs</th><th>Wkts</th></tr></thead>
        <tbody>{row.bowling.map((player, i) => <tr key={i} className="border-t border-line">
          <td className="py-3 pr-2 text-left wrap-anywhere">{player.name}</td>
          <td>{player.overs ?? "—"}</td><td>{player.runs ?? "—"}</td><td className="font-bold">{player.wickets ?? "—"}</td>
        </tr>)}</tbody>
      </table>}
    </>}
  </Card>;
}

function overList(data: Details) {
  return data.commentary.flatMap(row => row.overs.map(over => ({
    ...over, team: row.team, inning: row.inning,
  }))).reverse();
}

type Overs = ReturnType<typeof overList>;
type Delivery = Overs[number]["balls"][number];

function Marker({ ball }: { ball: Delivery }) {
  return <span className={`marker ${ball.runs === 6 ? "six" : ball.runs === 4 ? "four" : ""}`}>
    {ball.runs}{ball.extra}
  </span>;
}

function view(data: CentreData) {
  const overs = overList(data);
  const updates = scoreUpdates(data.points ?? []);
  const latest = updates[0];
  // Provider coverage can stop after a previous innings.
  const fallback = latest && (!overs.length || overs[0].team !== latest.team);
  return { overs, updates: fallback ? updates : [] };
}

function LivePanels({ data }: { data: CentreData }) {
  const chat = useChat(data.game.id, "sportscore");
  const { refresh } = chat;
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await refresh(controller.signal);
      if (!controller.signal.aborted) timer = setTimeout(poll, 5000);
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [refresh]);
  const [paused, setPaused] = useState<ReturnType<typeof view> | null>(null);
  const current = view(data);
  const { overs, updates } = paused ?? current;
  const [limit, setLimit] = useState(12);
  const rows = overs.flatMap(over => over.balls.map((ball, index) => ({ over, ball, index })).reverse());
  return <FanPanels chat={chat} connected missingCoverage={!current.overs.length || !!current.updates.length}>
    <Card className="ball-feed">
      <div className="feed-heading">
        <h2><Icon name="live" />{updates.length ? "Score updates" : "Ball by ball"}</h2>
        <Button variant="outline" disabled={!rows.length && !updates.length} onClick={() => setPaused(paused ? null : current)}>
          {paused ? "Resume" : "Pause feed"}
        </Button>
      </div>
      {paused && <p className="pause-note" role="status">Feed paused. The score is still updating.</p>}
      <Divider />
      {!!updates.length && <>
        <p className="pause-note">Changes between SportScore snapshots. Each update can cover multiple deliveries.</p>
        <ol>{updates.slice(0, limit).map(item =>
          <li className="delivery" key={item.time}>
            <div className="position">{item.position}<small>ov</small></div>
            <span className={item.marker.endsWith("W") ? "marker wicket" : "marker"}>{item.marker}</span>
            <div className="wrap-anywhere"><strong>{item.team} · {item.score}</strong>
              <p>{item.text}</p>
            </div>
            <time className="after-score text-sm text-muted" dateTime={new Date(item.time).toISOString()}>
              {new Date(item.time).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"})}
            </time>
          </li>)}</ol>
        {limit < updates.length && <Button className="mx-auto my-4" variant="outline" onClick={() => setLimit(limit + 12)}>Show older updates</Button>}
        {!!rows.length && <p className="pause-note">Earlier deliveries from SportScore</p>}
      </>}
      {!rows.length && !updates.length && <EmptyState>SportScore has no delivery data for this match yet.</EmptyState>}
      <ol>{rows.slice(0, limit).map(({ over, ball, index }) =>
        <li className="delivery" key={[over.inning, over.over, index].join("-")}>
          <div className="position">{over.over - 1}.{ball.ball}<small>Inn {over.inning}</small></div>
          <Marker ball={ball} />
          <div className="wrap-anywhere"><strong>{over.team}</strong>
            <p>{ball.extra ? ball.extra + " · " : ""}{ball.runs === 0 ? "Dot ball" : ball.runs === 1 ? "1 run" : ball.runs + " runs"}</p>
          </div>
        </li>)}</ol>
      {rows.length > limit && <Button className="mx-auto my-4" variant="outline" onClick={() => setLimit(limit + 12)}>Show older balls</Button>}
    </Card>
  </FanPanels>;
}

export function SportScoreCentre({ id }: { id: string }) {
  const [refresh, setRefresh] = useState(0);
  const [track] = useState(createTracker);
  const { data, error } = useScores<CentreData>("/sportscore/" + encodeURIComponent(id), 30000, refresh, track);
  const board = useScores<Board>(error && !data ? "/sportscore" : null, 60000, refresh);
  const game = data?.game ?? board.data?.matches.find(item => item.id === id);
  useEffect(() => { if (game) saveLiveScores([game]); }, [game]);
  const batting = game?.label?.match(/\((home|away)\)/i)?.[1].toLowerCase();
  const current = batting ? game?.teams[batting === "home" ? 0 : 1]?.innings?.at(-1) : undefined;
  const [whole, part = 0] = String(current?.overs ?? "").split(".").map(Number);
  const balls = whole * 6 + part;
  const rate = current?.runs != null && balls > 0 ? (current.runs * 6 / balls).toFixed(2) : null;
  const live = game?.status === "live";
  const update = data && scoreUpdates(data.points ?? [])[0];
  const spoken = game?.teams.filter(team => team.score).map(team => team.name + " " + team.score?.replaceAll("/", " for ")).join(". ");
  return <div className="centre real-centre">
    <div className="centre-heading">
      <Link href="/live" className="back-link">← Live matches</Link>
      <a href="https://sportscore.com/" className="text-sm underline" title="Sports data by SportScore">Powered by SportScore</a>
    </div>
    {error && <Card className="retry mb-4">
      <p role="status">{data && "Last known scorecard · "}{error}</p>
      <Button variant="outline" onClick={() => setRefresh(value => value + 1)}>Retry</Button>
    </Card>}
    {!game && !error && <Loading>Loading match centre…</Loading>}
    {game && !live && <Card><EmptyState>Match centre is available during live play only.</EmptyState></Card>}
    {game && !live && <InningsPicks id={game.id} />}
    {game && live && <>
      <div className="centre-heading">
        <h1>{game.teams.map(team => team.name).join(" vs ")}</h1>
        {update ? <SpokenCommentary feed={[update]} /> :
          data?.updated && spoken && <SpokenCommentary feed={[{ seq: Date.parse(data.updated), commentary: spoken }]} />}
      </div>
      <section aria-label="Scoreboard" className="scoreboard">
        <div className="board-header">
          <span className="eyebrow"><span aria-hidden="true" />{error ? "Last known" : labels[game.status] ?? game.status}</span>
          <strong className="wrap-anywhere">{game.competition}</strong>
        </div>
        <div className="board-teams" aria-live="polite">
          {game.teams.map((team, index) => <div className="team" key={team.name}>
            <span aria-hidden="true" className="crest">{team.name.slice(0, 2).toUpperCase()}</span>
            <div className="min-w-0 wrap-anywhere"><strong>{team.name}</strong>
              {batting && <small>{(index === 0 ? "home" : "away") === batting ? "Batting" : "Bowling"}</small>}
            </div>
            <div className="board-score min-w-0 wrap-anywhere">{team.score || "—"}
              {team.innings?.map((item, i) => <small key={i}>
                {item.super_over ? "Super over" : "Innings " + (i + 1)} · {item.overs ?? "—"} ov
              </small>)}
            </div>
          </div>)}
        </div>
        <div className="board-footer"><strong>{game.result || game.label}</strong>{rate && <span>Run rate <b>{rate}</b></span>}</div>
      </section>
      <InningsPicks id={game.id} live target={error ? null : data?.inningsTarget} updated={data?.updated} />
      {data?.prediction && !error && <SportScorePick id={game.id} {...data.prediction} />}
      {data && <LivePanels data={data} />}
      <p className="my-4 text-sm text-muted">{[data?.venue, data?.city, game.country, "Started " + stamp(game.time),
        data?.updated && "Updated " + stamp(data.updated)].filter(Boolean).join(" · ")}</p>
      {data && <Players innings={data.innings} />}
    </>}
  </div>;
}
