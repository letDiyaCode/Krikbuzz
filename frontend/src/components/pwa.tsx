"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

function monitor(change: () => void) {
  window.addEventListener("online", change);
  window.addEventListener("offline", change);
  return () => {
    window.removeEventListener("online", change);
    window.removeEventListener("offline", change);
  };
}

export function useOffline() {
  return useSyncExternalStore(monitor, () => !navigator.onLine, () => false);
}

type InstallEvent = Event & { prompt: () => Promise<unknown> };

export function useAppAvailability() {
  const offline = useOffline();
  const [install, setInstall] = useState<InstallEvent>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const offer = (event: Event) => {
      event.preventDefault();
      setInstall(event as InstallEvent);
    };
    const installed = () => setInstall(undefined);
    window.addEventListener("beforeinstallprompt", offer);
    window.addEventListener("appinstalled", installed);
    void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" })
      .catch(() => setFailed(true));
    return () => {
      window.removeEventListener("beforeinstallprompt", offer);
      window.removeEventListener("appinstalled", installed);
    };
  }, []);
  const promptInstall = install && !offline && !failed ? () => {
    setInstall(undefined);
    void install.prompt().catch(() => setInstall(install));
  } : undefined;
  return { offline, failed, promptInstall };
}

export function AppAvailability({ offline, failed }: { offline: boolean; failed: boolean }) {
  if (offline) return <div className="app-notice" role="status">
    Offline · Scores may be out of date.
    {!failed && <a href="/offline.html">View saved scorecards</a>}
  </div>;
  if (failed) return <p className="app-notice" role="status">Offline access unavailable.</p>;
  return null;
}
