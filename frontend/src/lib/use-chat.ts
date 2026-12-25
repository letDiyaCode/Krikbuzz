import { useCallback, useRef, useState } from "react";
import { request } from "./api";

export type Message = {
  id: string; matchId: string; name: string; userId: string; message: string; createdAt: string;
};

function recent(items: Message[]) {
  const byId = new Map(items.map(item => [item.id, item]));
  return [...byId.values()].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).slice(-50);
}

export function useChat(id: string) {
  const [messages, setMessages] = useState<Message[]>();
  const [failed, setFailed] = useState(false);
  const pending = useRef<Message[] | null>(null);

  const merge = useCallback((items: Message[]) => {
    const incoming = items.filter(item => item.matchId === id);
    pending.current?.push(...incoming);
    setMessages(previous => recent([...(previous ?? []), ...incoming]));
  }, [id]);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    // Replace stale history on reconnect, keeping events received during the read.
    const arriving: Message[] = [];
    pending.current = arriving;
    try {
      const result = await request<{ messages: Message[] }>(`/matches/${encodeURIComponent(id)}/chat`, { signal });
      if (signal?.aborted || pending.current !== arriving) return;
      setMessages(recent([...result.messages, ...arriving]));
      setFailed(false);
    } catch {
      if (!signal?.aborted && pending.current === arriving) setFailed(true);
    } finally {
      if (pending.current === arriving) pending.current = null;
    }
  }, [id]);

  return { messages, failed, merge, refresh };
}
