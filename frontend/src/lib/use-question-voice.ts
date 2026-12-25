"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// Some browsers still expose recognition only under the webkit prefix.
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: (event: { results: SpeechRecognitionResultList }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
  start(): void;
  abort(): void;
};
type Constructor = new () => Recognition;
type VoiceWindow = Window & { SpeechRecognition?: Constructor; webkitSpeechRecognition?: Constructor };

const noSpeech = "No clear question heard. Try again or type your question.";
function failure(code: string) {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
    case "NotAllowedError":
    case "SecurityError": return "Microphone access denied. Allow access in browser settings or type your question.";
    case "audio-capture": return "Microphone unavailable. Check your device or type your question.";
    case "network": return "Voice input lost its connection. Try again or type your question.";
    case "no-speech": return noSpeech;
    default: return "Voice input failed. Try again or type your question.";
  }
}

export function useQuestionVoice(visible: boolean, onTranscript: (text: string) => void) {
  const [mode, setMode] = useState<"idle" | "listening" | "reading">("idle");
  const [message, setMessage] = useState("");
  const active = useRef<(() => void) | null>(null);

  const stop = useCallback((notice = "") => {
    const cancel = active.current;
    active.current = null;
    if (cancel) {
      cancel();
      window.dispatchEvent(new Event("krikbuzz:voice-end"));
    }
    setMode("idle");
    setMessage(notice);
  }, []);

  useEffect(() => {
    if (!visible) return;
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      stop();
    };
  }, [visible, stop]);

  function listen() {
    stop();
    const browser = window as VoiceWindow;
    const Recognizer = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Recognizer) {
      setMessage("Voice input is unavailable in this browser. Type your question instead.");
      return;
    }
    try {
      const recognition = new Recognizer();
      recognition.lang = "en-IN";
      recognition.continuous = false;
      recognition.interimResults = false;
      const timer = setTimeout(() => stop(noSpeech), 30_000);
      const cancel = () => {
        clearTimeout(timer);
        recognition.abort();
      };
      active.current = cancel;
      window.dispatchEvent(new Event("krikbuzz:voice-start"));
      setMode("listening");
      setMessage("Listening…");
      recognition.onresult = ({ results }) => {
        if (active.current !== cancel) return;
        const parts = Array.from(results);
        if (!parts.length || parts.some(part => !part.isFinal)) return;
        const text = parts.map(part => part[0]?.transcript.trim()).join(" ").trim();
        if (!text) return stop(noSpeech);
        if (text.length > 500) return stop("Question too long. Try a shorter question or type it.");
        stop("Review your question, then select Ask question.");
        onTranscript(text);
      };
      recognition.onerror = event => {
        if (active.current === cancel) stop(failure(event.error));
      };
      recognition.onend = () => {
        if (active.current === cancel) stop(noSpeech);
      };
      recognition.start();
    } catch (error) {
      stop(failure(error instanceof Error ? error.name : ""));
    }
  }

  function read(answer: string) {
    stop();
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      setMessage("Reading aloud is unavailable in this browser.");
      return;
    }
    try {
      const line = new SpeechSynthesisUtterance(answer);
      line.lang = "en-IN";
      const cancel = () => window.speechSynthesis.cancel();
      active.current = cancel;
      window.dispatchEvent(new Event("krikbuzz:voice-start"));
      setMode("reading");
      line.onend = () => { if (active.current === cancel) stop(); };
      line.onerror = () => { if (active.current === cancel) stop("Could not read the answer aloud."); };
      window.speechSynthesis.speak(line);
    } catch {
      stop("Could not read the answer aloud.");
    }
  }

  return { mode, message, listen, read, stop };
}
