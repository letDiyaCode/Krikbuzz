"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, request } from "@/lib/api";
import { Button, ErrorState, Input, Label } from "./ui";

type Mode = "login" | "signup" | "account";
type Session = {
  token: string;
  user: { id: string; name: string; email: string; role: "FAN" | "ADMIN" };
};

const SessionContext = createContext<{
  session: Session | null;
  open: (mode: Mode) => void;
  signOut: () => void;
} | null>(null);

export function useSession() {
  const value = useContext(SessionContext);
  if (!value) throw new Error("Missing session provider");
  return value;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("krikbuzz_session");

      if (saved) {
        const parsed: Session = JSON.parse(saved);

        const payload = parsed.token.split(".")[1]
          .replaceAll("-", "+")
          .replaceAll("_", "/");

        const { exp } = JSON.parse(atob(payload));

        if (typeof exp === "number" && exp * 1000 > Date.now()) {
          setSession(parsed);
        } else {
          localStorage.removeItem("krikbuzz_session");
        }
      }
    } catch {
      localStorage.removeItem("krikbuzz_session");
    }
  }, []);


  const [mode, setMode] = useState<Mode | null>(null);
  const [expired, setExpired] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!session) return;
    // Expiry is only a UI hint. The backend verifies the JWT on protected requests.
    const payload = session.token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/");
    const { exp } = JSON.parse(atob(payload));
    const timer = setTimeout(() => {
      setSession(null);
      setExpired(true);
      setMode("login");
    }, Math.max(0, exp * 1000 - Date.now()));
    return () => clearTimeout(timer);
  }, [session]);

  useEffect(() => {
    if (mode) dialog.current?.showModal();
    else dialog.current?.close();
  }, [mode]);

  function signOut() {
    localStorage.removeItem("krikbuzz_session");
    setSession(null);
    setExpired(true);
    setMode(null);
  }

  return (
    <SessionContext.Provider value={{ session, open: setMode, signOut }}>
      {children}
      <dialog ref={dialog} aria-labelledby="account-title" onClose={() => {
        setExpired(false);
        setMode(null);
      }}>
        <div className="flex items-center justify-between gap-3">
          <h2 id="account-title">{mode === "signup" ? "Create account" : mode === "account" ? "Your account" : "Sign in"}</h2>
          <button type="button" className="close-dialog" aria-label="Close" onClick={() => setMode(null)}>×</button>
        </div>
        {expired && <p role="status">Your session expired. Sign in again to continue.</p>}
        {mode === "account" && session && (
          <div className="grid gap-4 pt-4 wrap-anywhere">
            <strong>{session.user.name}</strong>
            <p>{session.user.email}</p>
            <p>{session.user.role === "ADMIN" ? "Administrator" : "Fan"}</p>
            <Button variant="outline" onClick={signOut}>Sign out</Button>
          </div>
        )}
        {(mode === "signup" || mode === "login") && (
          <AuthForm key={mode} mode={mode} onSuccess={result => { localStorage.setItem("krikbuzz_session", JSON.stringify(result)); setSession(result); setMode(null); }} />
        )}
      </dialog>
    </SessionContext.Provider>
  );
}

function AuthForm({ mode, onSuccess }: { mode: "login" | "signup"; onSuccess: (result: Session) => void }) {
  const { open } = useSession();
  const signup = mode === "signup";
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const [role, setRole] = useState<"FAN" | "ADMIN">("FAN");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (controller.current) return;
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email")).trim();
    const password = String(form.get("password"));
    const name = String(form.get("name")).trim();
    const invitationCode = String(form.get("invitationCode")).trim();
    if (signup && !name) return setError("Enter a display name.");
    if (signup && role === "ADMIN" && !invitationCode) {
      return setError("Enter the administrator invitation code.");
    }
    if (!password.trim() || new TextEncoder().encode(password).length > 72) {
      return setError("Use a nonblank password of 8 or more characters, up to 72 bytes.");
    }
    setError("");
    setBusy(true);
    const { signal } = controller.current = new AbortController();
    try {
      const result = await request<Session>(`/auth/${mode}`, {
        body: signup
          ? { name, email, password, role, ...(role === "ADMIN" ? { invitationCode } : {}) }
          : { email, password },
        signal,
      });
      if (!signal.aborted) onSuccess(result);
    } catch (err) {
      if (!signal.aborted) setError(err instanceof ApiError ? err.message : "Could not reach the server. Please try again.");
    } finally {
      controller.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="account-form" aria-busy={busy}>
      {signup && <>
        <Label htmlFor="name">Display name</Label>
        <Input id="name" name="name" autoComplete="nickname" maxLength={100} required />
        <Label htmlFor="role">Account type</Label>
        <select id="role" name="role" className="input" value={role} onChange={event => setRole(event.currentTarget.value as "FAN" | "ADMIN")}>
          <option value="FAN">Fan</option>
          <option value="ADMIN">Admin</option>
        </select>
        {role === "ADMIN" && <>
          <Label htmlFor="invitationCode">Administrator invitation code</Label>
          <Input id="invitationCode" name="invitationCode" type="password" autoComplete="off" maxLength={256} required />
        </>}
      </>}
      <Label htmlFor="email">Email</Label>
      <Input id="email" name="email" type="email" autoComplete="email" maxLength={254} required />
      <Label htmlFor="password">Password</Label>
      <div className="relative">
        <Input id="password" name="password" type={visible ? "text" : "password"}
          autoComplete={signup ? "new-password" : "current-password"} required minLength={8} />
        <button type="button" className="show-password" onClick={() => setVisible(!visible)}>
          {visible ? "Hide" : "Show"}
        </button>
      </div>
      {signup && <p className="text-sm text-muted">At least 8 characters, up to 72 bytes.</p>}
      {error && <ErrorState>{error}</ErrorState>}
      <Button className="mt-3" type="submit" disabled={busy}>
        {busy ? "Please wait…" : signup ? "Create account" : "Sign in"}
      </Button>
      <button type="button" disabled={busy} className="account-switch"
        onClick={() => open(signup ? "login" : "signup")}>
        {signup ? "Already registered? Sign in" : "New here? Create account"}
      </button>
    </form>
  );
}
