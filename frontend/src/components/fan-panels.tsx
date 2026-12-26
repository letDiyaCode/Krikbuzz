"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, request } from "@/lib/api";
import type { useChat, Message } from "@/lib/use-chat";
import { useQuestionVoice } from "@/lib/use-question-voice";
import type { Match } from "@/lib/match";
import { Icon } from "./icons";
import { useSession } from "./session";
import { Standings } from "./standings";
import { Button, Card, EmptyState, ErrorState, Input, Label, Loading } from "./ui";

type Chat = ReturnType<typeof useChat>;

function ChatComposer({ chat, token }: { chat: Chat; token: string }) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [remaining, setRemaining] = useState(0);
  const message = draft.trim();
  const length = Array.from(message).length;

  useEffect(() => {
    if (!remaining) return;
    const timer = setTimeout(() => setRemaining(remaining - 1), 1000);
    return () => clearTimeout(timer);
  }, [remaining]);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !message || length > 500 || remaining) return;
    setBusy(true);
    setError("");
    try {
      const saved = await request<Message>(`${chat.path}/chat`, { token, body: { message } });
      chat.merge([saved]);
      setDraft("");
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) setRemaining(err.retryAfter ?? 10);
      else setError(err instanceof ApiError ? err.message : "Message not sent. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="composer" onSubmit={send}>
      <div role="group" aria-label="Quick replies" className="flex flex-wrap gap-2">
        {["Hello", "Great shot!", "Well bowled!", "What a catch!", "👏"].map(reply =>
          <button key={reply} type="button" className="rounded-full border border-line px-3 py-1 text-sm"
            disabled={busy} onClick={() => { setDraft(reply); setError(""); }}>
            {reply}
          </button>)}
      </div>
      <Label htmlFor="chat-text" className="sr-only">Chat message</Label>
      <div className="flex gap-2">
        <Input id="chat-text" placeholder="Write a message…" value={draft} readOnly={busy}
          aria-describedby="chat-limit" aria-invalid={length > 500} onChange={e => setDraft(e.target.value)} />
        <Button type="submit" aria-label="Send message" disabled={busy || !message || length > 500 || remaining > 0}>
          <Icon name="send" />
        </Button>
      </div>
      <p id="chat-limit" className="hint" role="status">
        {busy ? "Checking message…" : remaining ? `Try again in ${remaining}s` :
          length > 500 ? `Remove ${length - 500} characters` : `Moderated chat · ${length}/500`}
      </p>
      {error && <ErrorState>{error}</ErrorState>}
    </form>
  );
}

function FanChat({ chat, visible }: { chat: Chat; visible: boolean }) {
  const { session, open } = useSession();
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const { messages, failed } = chat;
  useEffect(() => {
    const node = log.current;
    if (node && following.current) node.scrollTop = node.scrollHeight;
  }, [messages, visible]);

  return <>
    {failed && <ErrorState>History unavailable <Button variant="outline" onClick={() => chat.refresh()}>Retry</Button></ErrorState>}
    <div className="chat-log" role="log" ref={log} tabIndex={0} aria-label="Fan chat"
      onScroll={event => {
        const el = event.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}>
      {!messages && !failed && <Loading>Loading chat…</Loading>}
      {messages?.length === 0 && <EmptyState>Start the conversation</EmptyState>}
      {messages?.map(item => <article key={item.id}>
        <div className="flex justify-between gap-2">
          <strong>{item.name}{item.userId === session?.user.id && " (you)"}</strong>
          <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
        </div>
        <p>{item.message}</p>
      </article>)}
    </div>
    {session ? <ChatComposer key={session.user.id} token={session.token} chat={chat} /> :
      <Button className="m-4" onClick={() => open("login")}>Sign in to chat</Button>}
  </>;
}

function Ask({ path, visible }: { path: string; visible: boolean }) {
  const { session, open } = useSession();
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const voice = useQuestionVoice(visible, text => {
    setQuestion(text);
    setAnswer("");
    setError("");
    input.current?.focus();
  });
  const listening = voice.mode === "listening";
  const reading = voice.mode === "reading";
  async function ask(event: React.FormEvent) {
    event.preventDefault();
    if (!session) return open("login");
    if (!question.trim() || busy || listening) return;
    voice.stop();
    setError("");
    setBusy(true);
    setAnswer("");
    try {
      const result = await request<{ answer: string }>(`${path}/ask`, {
        token: session.token, body: { question: question.trim() },
      });
      setAnswer(result.answer);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not get an answer. Try again.");
    } finally {
      setBusy(false);
    }
  }
  function edit(text: string) {
    voice.stop();
    setQuestion(text);
    setAnswer("");
    setError("");
  }
  return <form className="ask" onSubmit={ask}>
    <Label htmlFor="question">Ask the Match</Label>
    <p className="hint">{path.startsWith("/sportscore/") ? "Ask about scores, wickets, run rates or the top scorer." : "Ask about scores, wickets, run rate or a batter’s runs. For a player, use an ID such as mumbai:1."}</p>
    <div className="suggestions">
      {["Who is the top scorer?", "What is the run rate?", "How many wickets have fallen?"].map(prompt =>
        <button key={prompt} type="button" disabled={busy} onClick={() => edit(prompt)}>{prompt}</button>)}
    </div>
    {session && <>
      <Button variant="outline" disabled={busy} aria-describedby="voice-hint"
        onClick={() => listening ? voice.stop("Voice input cancelled.") : voice.listen()}>
        <Icon name="mic" />{listening ? "Cancel listening" : "Speak question"}
      </Button>
      <p className="hint" id="voice-hint">Speak in English. Your browser may process audio online. Review the text before sending.</p>
    </>}
    <textarea ref={input} id="question" className="input" maxLength={500} value={question}
      placeholder="Ask a question…" onChange={e => edit(e.target.value)} readOnly={busy} />
    <Button type="submit" disabled={busy || listening || (!!session && !question.trim())}>
      {busy ? "Checking match data…" : session ? "Ask question" : "Sign in to ask"}
    </Button>
    {answer && <>
      <p role="status" className="answer">{answer}</p>
      <Button variant="outline" disabled={listening} onClick={() => reading ? voice.stop() : voice.read(answer)}>
        <Icon name="speaker" />{reading ? "Stop reading" : "Read answer aloud"}
      </Button>
    </>}
    <p className="hint empty:hidden" role="status">{voice.message}</p>
    {error && <ErrorState>{error}</ErrorState>}
  </form>;
}

const panels = [["Chat", "chat"], ["Ask AI", "ask"], ["Ranks", "trophy"]] as const;

export function FanPanels({ match, chat, connected, children, overs, missingCoverage }: {
  missingCoverage?: boolean; match?: Match; chat: Chat; connected: boolean; children: ReactNode; overs?: ReactNode;
}) {
  const [tab, setTab] = useState<"Feed" | typeof panels[number][0]>("Feed");
  const active = tab === "Feed" ? "Chat" : tab;
  const { session } = useSession();
  const completed = match?.innings.map(i => Math.floor(i.legalBalls / 6)).join("-");
  const revision = `${match?.currentCycle}-${completed}-${connected}`;
  return (
    <div className="centre-panels" data-panel={tab}>
      {[true, false].map(mobile => (
        <div key={String(mobile)} className={`panel-switch ${mobile ? "mobile" : "desktop"}`}
          role="group" aria-label="Match panels">
          {mobile && <button aria-pressed={tab === "Feed"} onClick={() => setTab("Feed")}>Feed</button>}
          {panels.map(([label, icon]) => (
            <button key={label} aria-pressed={(mobile ? tab : active) === label} onClick={() => setTab(label)}>
              <Icon name={icon} size={17} />{label}
            </button>
          ))}
        </div>
      ))}
      {children}
      <Card className="fan-card">
        <div hidden={active !== "Chat"}>
          <FanChat chat={chat} visible={tab === "Chat"} />
        </div>
        <div hidden={active !== "Ask AI"}>
          <Ask visible={active === "Ask AI"} key={`${session?.user.id}-${match?.currentCycle}`} path={chat.path} />
        </div>
        <div hidden={active !== "Ranks"}>
          {missingCoverage && <p className="hint p-4">Over predictions are closed because SportScore has no ball-by-ball data for this innings.</p>}
          {match ? <Standings id={match.id} key={match.currentCycle} revision={revision} /> :
            <Standings id={chat.id} real />}
        </div>
      </Card>
      {overs}
    </div>
  );
}
