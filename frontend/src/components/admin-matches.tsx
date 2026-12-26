"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { ApiError, request } from "@/lib/api";
import { statuses } from "@/lib/match";
import { useSession } from "./session";
import { Button, Card, ErrorState, Input, Label, Loading } from "./ui";

type AdminMatch = {
  id: string;
  title: string;
  status: keyof typeof statuses;
  homeTeamId: string;
  awayTeamId: string;
  oversLimit: number;
  archivedAt: string | null;
  createdAt: string;
};

function message(error: unknown) {
  return error instanceof ApiError ? error.message : "Could not reach the server. Please try again.";
}

export function AdminMatches() {
  const { session, open } = useSession();
  const [matches, setMatches] = useState<AdminMatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [creating, setCreating] = useState(false);
  const [busyMatch, setBusyMatch] = useState("");
  const [confirmingArchive, setConfirmingArchive] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const token = session?.token;
    if (!token) return;
    const controller = new AbortController();
    async function load() {
      try {
        const result = await request<{ matches: AdminMatch[] }>("/matches/admin", {
          token,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setMatches(result.matches);
          setLoadError("");
        }
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(message(error));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [session?.token, refresh]);

  async function createMatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session || creating) return;
    const element = event.currentTarget;
    const form = new FormData(element);
    const body = {
      title: String(form.get("title")),
      homeTeamId: String(form.get("homeTeamId")),
      awayTeamId: String(form.get("awayTeamId")),
      oversLimit: Number(form.get("oversLimit")),
    };
    setCreating(true);
    setFormError("");
    setNotice("");
    try {
      const { match } = await request<{ match: AdminMatch }>("/matches", {
        token: session.token,
        body,
      });
      setMatches(current => [match, ...current]);
      element.reset();
      setNotice("Match created and is now live.");
    } catch (error) {
      setFormError(message(error));
    } finally {
      setCreating(false);
    }
  }

  async function archiveMatch(matchId: string) {
    if (!session || busyMatch) return;
    setBusyMatch(matchId);
    setFormError("");
    setNotice("");
    try {
      const { match } = await request<{ match: { id: string; archivedAt: string } }>(
        `/matches/${encodeURIComponent(matchId)}`,
        { token: session.token, method: "DELETE" },
      );
      setMatches(current => current.map(item =>
        item.id === match.id ? { ...item, archivedAt: match.archivedAt } : item));
      setConfirmingArchive("");
      setNotice("Match archived. Its history has been retained.");
    } catch (error) {
      setFormError(message(error));
    } finally {
      setBusyMatch("");
    }
  }

  if (session?.user.role !== "ADMIN") {
    return (
      <Card className="grid gap-3">
        <h1>Admin access required</h1>
        <p>Sign in with an administrator account to manage matches.</p>
        <Button className="w-fit" onClick={() => open("login")}>Sign in</Button>
      </Card>
    );
  }

  const activeMatches = matches.filter(match => !match.archivedAt);
  const archivedMatches = matches.filter(match => match.archivedAt);

  function matchCard(match: AdminMatch, archived = false) {
    return (
      <Card key={match.id} className="grid gap-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2>{match.title}</h2>
            <p className="text-sm text-muted">{match.homeTeamId} vs {match.awayTeamId} · {match.oversLimit} overs</p>
          </div>
          <span className="badge">{archived ? "Archived" : statuses[match.status]}</span>
        </div>
        {!archived && <Link className="button button-outline w-fit" href={`/matches/${encodeURIComponent(match.id)}`}>
          Open match
        </Link>}
        {!archived && (confirmingArchive === match.id ? (
          <div className="grid gap-2 sm:flex">
            <p className="text-sm text-muted">This hides the match from public lists and keeps its history.</p>
            <Button variant="destructive" disabled={busyMatch === match.id}
              onClick={() => void archiveMatch(match.id)}>
              {busyMatch === match.id ? "Archiving…" : "Confirm archive"}
            </Button>
            <Button variant="outline" disabled={!!busyMatch} onClick={() => setConfirmingArchive("")}>Cancel</Button>
          </div>
        ) : (
          <Button variant="outline" className="w-fit" disabled={!!busyMatch}
            onClick={() => setConfirmingArchive(match.id)}>Archive match</Button>
        ))}
      </Card>
    );
  }

  return (
    <div className="grid gap-6">
      <div>
        <h1>Match management</h1>
        <p className="text-muted">Create simulator matches or archive them without deleting their history.</p>
      </div>
      <Card className="grid gap-4 p-5">
        <h2>Create a live match</h2>
        <form className="grid gap-3" onSubmit={createMatch} aria-busy={creating}>
          <Label htmlFor="match-title">Match title</Label>
          <Input id="match-title" name="title" maxLength={100} required />
          <Label htmlFor="home-team">Home team</Label>
          <Input id="home-team" name="homeTeamId" maxLength={100} required />
          <Label htmlFor="away-team">Away team</Label>
          <Input id="away-team" name="awayTeamId" maxLength={100} required />
          <Label htmlFor="overs-limit">Overs per innings</Label>
          <Input id="overs-limit" name="oversLimit" type="number" min={1} max={50} defaultValue={20} required />
          {formError && <ErrorState>{formError}</ErrorState>}
          {notice && <p role="status">{notice}</p>}
          <Button type="submit" className="w-fit" disabled={creating}>
            {creating ? "Creating…" : "Create match"}
          </Button>
        </form>
      </Card>

      <section className="grid gap-3" aria-labelledby="active-matches-title">
        <h2 id="active-matches-title">Active matches</h2>
        {loading && <Loading>Loading matches…</Loading>}
        {loadError && <ErrorState>{loadError}</ErrorState>}
        {loadError && <Button variant="outline" className="w-fit" onClick={() => {
          setLoading(true);
          setRefresh(value => value + 1);
        }}>Retry</Button>}
        {!loading && !loadError && !activeMatches.length && <p>No active matches yet.</p>}
        {activeMatches.map(match => matchCard(match))}
      </section>

      {!!archivedMatches.length && <section className="grid gap-3" aria-labelledby="archived-matches-title">
        <h2 id="archived-matches-title">Archived matches</h2>
        {archivedMatches.map(match => matchCard(match, true))}
      </section>}
    </div>
  );
}
