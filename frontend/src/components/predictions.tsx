"use client";

import { useState } from "react";
import { ApiError, request } from "@/lib/api";
import type { Ball, Match } from "@/lib/match";
import { useSession } from "./session";
import { Icon } from "./icons";
import { Button, Card, ErrorState } from "./ui";

export function Predictions({ match, latest, connected }: { match: Match; latest?: Ball; connected: boolean }) {
  const { session } = useSession();
  // Even an illegal attempt in the last over of the chase opens the next match.
  const lastOver = latest?.innings === match.currentInnings ? latest.over : 0;
  const rollover = match.status === "COMPLETED" ||
    (match.status === "LIVE" && match.currentInnings === 2 && lastOver === match.oversLimit);
  const cycle = match.currentCycle + Number(rollover);
  const innings = rollover ? 1 : match.currentInnings;
  const over = rollover ? 1 : lastOver + 1;
  const available = rollover || (match.status === "LIVE" && over <= match.oversLimit);
  return (
    <Card className="prediction">
      <div>
        <h2><Icon name="target" />{rollover ? "Next match · Predict over 1" :
          available ? `Predict over ${over}` : "Predictions closed"}</h2>
        <p className="hint">{available ? `Innings ${innings} · Total runs including extras` : "No unstarted overs in this innings."}</p>
      </div>
      {available && <Pick key={`${session?.user.id}-${cycle}-${innings}-${over}`}
        matchId={match.id} cycle={cycle} innings={innings} over={over} connected={connected} />}
    </Card>
  );
}

export function SportScorePick({ id, innings, over, team }: {
  id: string; innings: number; over: number; team: string;
}) {
  const { session } = useSession();
  return <Card className="prediction">
    <div>
      <h2><Icon name="target" />Predict over {over}</h2>
      <p className="hint">{team} · Innings {innings} · Runs including extras</p>
    </div>
    <Pick key={`${session?.user.id}-${id}-${innings}-${over}`} matchId={id} innings={innings} over={over} connected />
  </Card>;
}

function Pick({ matchId, cycle, innings, over, connected }: {
  matchId: string; cycle?: number; innings: number; over: number; connected: boolean;
}) {
  const { session, open } = useSession();
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState("");
  const [error, setError] = useState("");

  async function submit() {
    if (!session) return open("login");
    if (busy || !choice || !connected || locked) return;
    setBusy(true);
    setError("");
    try {
      await request(`/${cycle == null ? "sportscore" : "matches"}/${encodeURIComponent(matchId)}/predictions`, {
        token: session.token,
        body: { cycleId: cycle == null ? undefined : `c${cycle}`, innings, over, bucket: choice },
      });
      setLocked(`Prediction saved · ${choice} runs`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setLocked(err.message);
      else setError(err instanceof ApiError ? err.message : "Could not submit. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pick">
      {locked ? <strong role="status">{locked}</strong> : <>
        <div className="buckets" role="group" aria-label="Predicted runs">
          {["0-5", "6-10", "11+"].map(bucket => <button key={bucket} disabled={!connected || busy}
            aria-pressed={bucket === choice} onClick={() => setChoice(bucket)}>{bucket}</button>)}
        </div>
        <Button disabled={!connected || busy || (!!session && !choice)} onClick={submit}>
          {!connected ? "Waiting for connection" : busy ? "Submitting…" : session ? "Submit prediction" : "Sign in to predict"}
        </Button>
      </>}
      {error && <ErrorState>{error}</ErrorState>}
    </div>
  );
}
