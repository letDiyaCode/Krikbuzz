"use client";

import { useEffect, useState } from "react";
import { ApiError, request } from "@/lib/api";
import type { Details } from "@/lib/use-sportscore";
import { useSession } from "./session";
import { Button, Card } from "./ui";
import { Icon } from "./icons";

type Target = NonNullable<Details["inningsTarget"]>;
type History = {
  innings: (Target & { choice: number; finalRuns: number | null; points: number | null })[];
  overs: { team: string; innings: number; over: number; bucket: string; points: number | null }[];
};

function ranges(n: number) {
  return [n + "–" + (n + 9), (n + 10) + "–" + (n + 29), (n + 30) + "+"];
}

function result(points: number | null) {
  return points == null ? "Pending verification" : (points === 10 ? "Correct" : "Incorrect") + " · +" + points + " pts";
}

function FinalScore({ path, target, saved }: { path: string; target: Target; saved: () => void }) {
  const { session, open } = useSession();
  const [choice, choose] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit() {
    if (!session) return open("login");
    if (busy || choice == null) return;
    setBusy(true);
    try {
      await request(path + "/innings-picks", { token: session.token, body: { ...target, choice } });
      saved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save prediction. Try again.");
      setBusy(false);
    }
  }
  return <div className="pick">
    <div className="buckets flex-wrap" role="group" aria-label="Final innings score">
      {ranges(target.baseline).map((range, index) => <button key={range} disabled={busy}
        aria-pressed={choice === index} onClick={() => choose(index)}>{range}</button>)}
    </div>
    <Button disabled={busy || (!!session && choice == null)} onClick={submit}>
      {!session ? "Sign in to predict" : busy ? "Saving…" : "Submit innings pick"}
    </Button>
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function InningsPicks(props: { id: string; live?: boolean; target?: Details["inningsTarget"]; updated?: string }) {
  const { session } = useSession();
  return <Picks key={props.id + ":" + session?.user.id} {...props} token={session?.token} />;
}

function Picks({ id, live, target, updated, token }: {
  id: string; live?: boolean; target?: Details["inningsTarget"]; updated?: string; token?: string;
}) {
  const path = "/sportscore/" + encodeURIComponent(id);
  const [history, setHistory] = useState<History>();
  const [revision, refresh] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = () => request<History>(path + "/my-picks", { token, signal }).then(data => {
      if (!signal.aborted) { setHistory(data); setFailed(false); }
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    void load();
    const timer = setInterval(load, 30000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [path, token, revision, updated]);
  const picked = history?.innings.some(p => p.team === target?.team && p.innings === target.innings);
  return <>
    {live && <Card className="prediction">
      <div>
        <h2><Icon name="target" />Fan prediction</h2>
        <p className="hint">{!target ? "Waiting for SportScore to confirm the batting team and score."
          : picked ? "Prediction saved. Check your result below when the innings ends."
          : target.team + " · Innings " + target.innings + " · Predict the final score, including extras."}</p>
      </div>
      {target && !picked && <FinalScore key={JSON.stringify(target)} path={path} target={target}
        saved={() => refresh(v => v + 1)} />}
    </Card>}
    {failed && <p role="status">Could not load your picks. <button className="underline" onClick={() => refresh(v => v + 1)}>Retry</button></p>}
    {history && (history.innings.length > 0 || history.overs.length > 0) &&
      <section className="grid gap-2 p-4 mt-3 rounded-xl bg-surface border border-line" aria-live="polite">
        <h2 className="font-bold">Your predictions</h2>
        {history.innings.map(p => <p key={p.team + p.innings}>{p.team} · Innings {p.innings} · Pick {ranges(p.baseline)[p.choice]}
          {p.finalRuns != null && " · Final score " + p.finalRuns} · <strong>{result(p.points)}</strong></p>)}
        {history.overs.map(p => <p key={p.innings + ":" + p.over}>{p.team} · Innings {p.innings} · Over {p.over} · Pick {p.bucket} · <strong>{result(p.points)}</strong></p>)}
      </section>}
  </>;
}
