"use client";

import { useEffect, useRef, useState } from "react";
import type { Ball } from "@/lib/match";
import { Icon } from "./icons";

export function SpokenCommentary({ feed }: { feed: Pick<Ball, "seq" | "commentary">[] }) {
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState("");
  const paused = useRef(false);
  const lastSpoken = useRef(0);
  const active = useRef<SpeechSynthesisUtterance | null>(null);
  const latest = feed.find(ball => ball.commentary);

  useEffect(() => {
    // The browser has a single speech queue. Yield to the microphone and answer playback.
    function pause() {
      paused.current = true;
      if (active.current) {
        active.current = null;
        window.speechSynthesis.cancel();
      }
    }
    const resume = () => { paused.current = false; };
    window.addEventListener("krikbuzz:voice-start", pause);
    window.addEventListener("krikbuzz:voice-end", resume);
    return () => {
      window.removeEventListener("krikbuzz:voice-start", pause);
      window.removeEventListener("krikbuzz:voice-end", resume);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    return () => {
      if (!active.current) return;
      active.current = null;
      window.speechSynthesis.cancel();
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || paused.current || !latest?.commentary || latest.seq <= lastSpoken.current) return;
    lastSpoken.current = latest.seq;
    const line = new SpeechSynthesisUtterance(latest.commentary);
    line.lang = "en-IN";
    line.onerror = () => {
      if (active.current !== line) return;
      setError("Audio unavailable on this device.");
      setEnabled(false);
    };
    active.current = line;
    // Keep pace with the latest commentary when a reconnect delivers several lines.
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(line);
  }, [enabled, latest]);

  function toggle() {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      setError("This browser does not support spoken commentary.");
      return;
    }
    lastSpoken.current = 0;
    setError("");
    setEnabled(!enabled);
  }

  return <div className="speech">
    <button onClick={toggle} aria-pressed={enabled} aria-label={enabled ? "Stop audio commentary" : "Listen to spoken commentary"}>
      <Icon name="speaker" size={17} />{enabled ? "Stop audio" : "Listen"}
    </button>
    <span role="status">{error || (enabled && !latest ? "Waiting for commentary" : "")}</span>
  </div>;
}
