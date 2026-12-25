"use client";

import { useState } from "react";
import { ApiError, request } from "@/lib/api";
import type { Ball, Match } from "@/lib/match";
import { useSession } from "./session";
import { Icon } from "./icons";
import { Button, Card, ErrorState } from "./ui";

export function Predictions({ match, latest, connected }: { match: Match; latest?: Ball; connected: boolean }) {
  const { session } = useSession();
  const innings = match.currentInnings;
  // The first attempt locks an over, even if the legal ball count did not change.
  const over = latest?.innings === innings ? latest.over + 1 : 1;
  const available = match.status === "LIVE" && over <= match.oversLimit;
  return (
    <Card className="prediction">
      <div>
        <h2><Icon name="target" />{available ? `Predict over ${over}` : "Predictions closed"}</h2>
        <p className="hint">{available ? `Innings ${innings} · Total runs including extras` : "No unstarted overs in this innings."}</p>
      </div>
      {available && <Pick key={`${session?.user.id}-${match.currentCycle}-${innings}-${over}`}
        match={match} over={over} connected={connected} />}
    </Card>
  );
}

function Pick({ match, over, connected }: { match: Match; over: number; connected: boolean }) {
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
      await request(`/matches/${encodeURIComponent(match.id)}/predictions`, {
        token: session.token,
        body: { cycleId: `c${match.currentCycle}`, innings: match.currentInnings, over, bucket: choice },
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
