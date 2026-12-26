"use client";

import { useState } from "react";
import { ApiError, request } from "@/lib/api";
import { useSession } from "./session";
import { Button, Card, ErrorState } from "./ui";

export function AdminSimulation({ matchId, connected }: { matchId: string; connected: boolean }) {
  const { session } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (session?.user.role !== "ADMIN") return null;
  const token = session.token;

  async function simulateDelivery() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await request(`/matches/${encodeURIComponent(matchId)}/simulate`, {
        token,
        body: {},
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not simulate a delivery. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="grid gap-3">
      <div>
        <h2>Admin controls</h2>
        <p className="text-sm text-muted">Add the next delivery to this match.</p>
      </div>
      {error && <ErrorState>{error}</ErrorState>}
      <Button onClick={simulateDelivery} disabled={!connected || busy}>
        {busy ? "Simulating…" : connected ? "Simulate next delivery" : "Connect to simulate"}
      </Button>
    </Card>
  );
}
