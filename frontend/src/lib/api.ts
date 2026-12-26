const origin = (process.env.NEXT_PUBLIC_API_ORIGIN || "http://localhost:4000").replace(/\/$/, "");

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfter?: number) {
    super(message);
  }
}

export async function request<T>(path: string, options: {
  body?: object; token?: string; signal?: AbortSignal; method?: "GET" | "POST" | "DELETE";
} = {}): Promise<T> {
  const { body, token, signal, method } = options;
  const timeout = AbortSignal.timeout(12_000);
  const response = await fetch(`${origin}/api${path}`, {
    method: method ?? (body ? "POST" : "GET"),
    cache: "no-store",
    headers: {
      ...(body && { "Content-Type": "application/json" }),
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: body && JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const result = await response.json();
  if (!response.ok) {
    throw new ApiError(response.status, result.error?.message || "Request failed. Please try again.",
      Number(response.headers.get("Retry-After")) || undefined);
  }
  return result;
}

export function matchSocketUrl(matchId: string, since: number) {
  const url = new URL("/ws", origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("matchId", matchId);
  url.searchParams.set("since", String(since));
  return url;
}
