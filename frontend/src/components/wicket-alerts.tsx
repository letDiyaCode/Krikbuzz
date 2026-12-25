"use client";

import { useEffect, useState } from "react";
import { ApiError, request } from "@/lib/api";
import { useSession } from "./session";

type Result = { enabled: boolean; unsubscribe?: boolean };

export function WicketAlerts({ matchId }: { matchId: string }) {
  const { session } = useSession();
  if (!session) return null;
  return <DeviceAlerts key={`${matchId}-${session.user.id}`} matchId={matchId} token={session.token} />;
}

function DeviceAlerts({ matchId, token }: { matchId: string; token: string }) {
  const path = `/matches/${encodeURIComponent(matchId)}/wicket-alerts`;
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!window.isSecureContext || !("serviceWorker" in navigator) ||
        !("PushManager" in window) || !("Notification" in window)) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function check() {
      try {
        const config = await request<{ publicKey: string | null }>(path + "/key", { token, signal });
        const registration = await navigator.serviceWorker.getRegistration("/");
        const subscription = await registration?.pushManager.getSubscription();
        const state = subscription && await request<Result>(path, {
          token, signal, body: { action: "status", subscription },
        });
        if (signal.aborted) return;
        setEnabled(!!state?.enabled);
        setPublicKey(config.publicKey);
        setFailed(false);
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    }
    void check();
    return () => controller.abort();
  }, [path, token, attempt]);

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      if (!enabled && Notification.permission !== "granted") {
        const permission = Notification.permission === "denied" ? "denied" : await Notification.requestPermission();
        if (permission !== "granted") {
          setMessage(permission === "denied" ? "Allow notifications in browser settings to enable alerts." : "Alerts remain off.");
          return;
        }
      }
      await navigator.serviceWorker.register("/sw.js");
      const registration = await navigator.serviceWorker.ready;
      let subscription = await registration.pushManager.getSubscription();
      if (!enabled && !subscription && publicKey) {
        const bytes = atob(publicKey.replaceAll("-", "+").replaceAll("_", "/"));
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: Uint8Array.from(bytes, char => char.charCodeAt(0)),
        });
      }
      if (!subscription) {
        setEnabled(false);
        setMessage("No active browser subscription.");
        return;
      }
      const result = await request<Result>(path, {
        token, body: { action: enabled ? "disable" : "enable", subscription },
      });
      setEnabled(result.enabled);
      if (result.unsubscribe) await subscription.unsubscribe();
      setMessage(result.enabled ? "Alerts stay on for this match on this device after sign-out." : "Wicket alerts off.");
    } catch (error) {
      setMessage(error instanceof ApiError ? error.message : "Could not update alerts. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (failed) return <div className="speech">Alerts unavailable. <button onClick={() => setAttempt(n => n + 1)}>Retry alerts</button></div>;
  if (!publicKey && !enabled) return null;
  return <div className="speech">
    <button aria-pressed={enabled} disabled={busy} onClick={toggle}>
      {enabled ? "Turn off wicket alerts" : "Enable wicket alerts"}
    </button>
    <span role="status">{busy ? "Updating alerts…" : message}</span>
  </div>;
}
