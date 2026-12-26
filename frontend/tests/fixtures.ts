import { test as base, expect, type Page, type WebSocketRoute } from "@playwright/test";

const match = {
  id: "engine-test", title: "Mumbai vs Delhi", homeTeamId: "mumbai", awayTeamId: "delhi",
  status: "LIVE", currentCycle: 1, currentInnings: 1, oversLimit: 20, lastSeq: 1,
  innings: [{ battingTeamId: "mumbai", number: 1, runs: 4, wickets: 0, legalBalls: 1 }],
};

export const ball = {
  type: "ball", matchId: "engine-test", seq: 1, cycleId: "c1", innings: 1, over: 1,
  delivery: {
    deliveryInOver: 1, strikerId: "mumbai:1", bowlerId: "delhi:7", batRuns: 4, totalRuns: 4,
    wides: 0, noBalls: 0, byes: 0, legByes: 0, dismissal: null, legal: true,
  },
  scoreAfter: { runs: 4, wickets: 0, legalBalls: 1, runRate: 24 },
  commentary: "Four through the covers!",
};

const user = { id: "fan", name: "Asha", email: "asha@example.test", role: "FAN" };
const message = {
  id: "first", matchId: match.id, type: "chat", name: "Avi", userId: "other",
  message: "Great start!", createdAt: "2026-01-01T12:00:00Z",
};

type MatchApi = {
  sockets: WebSocketRoute[];
  submissions: object[];
  failListing: boolean;
};

export const test = base.extend<{ api: MatchApi }>({
  api: [async ({ page }, use) => {
    const api: MatchApi = { sockets: [], submissions: [], failListing: false };
    const errors: string[] = [];
    const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
    const token = `test.${payload}.fixture`;
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", msg => {
      if (msg.type() === "error" && !msg.text().startsWith("Failed to load resource")) errors.push(msg.text());
    });
    await page.routeWebSocket(/\/ws\?/, ws => { api.sockets.push(ws); });
    await page.route("**/api/**", async route => {
      const req = route.request();
      const path = new URL(req.url()).pathname.slice(4);
      const json = (data: unknown, status = 200) => route.fulfill({ status, json: data });
      if (path === "/auth/login" || path === "/auth/signup") return json({ token, user });
      if (path === "/sportscore/test-live/leaderboard") return json({ leaderboard: [{ rank: 1, userId: user.id, name: user.name, points: 10 }] });
      if (/^\/sportscore\/[^/]+\/leaderboard$/.test(path)) return json({ leaderboard: [] });
      if (path === "/sportscore") {
        if (api.failListing) return json({ error: { message: "SportScore unavailable" } }, 503);
        return json({ partial: false, matches: [{
          id: "test-live", competition: "Test Series Australia vs New Zealand", status: "live",
          teams: [{ name: "Australia", score: "228/10" }, { name: "New Zealand", score: "275/6" }],
          time: "2026-12-25T23:30:00Z",
        }] });
      }
      if (path === "/matches") {
        if (api.failListing) return json({ error: { message: "Unavailable" } }, 503);
        return json({ matches: [match] });
      }
      if (path === "/matches/engine-test/balls") return json({ balls: [ball] });
      if (path === "/matches/engine-test/summaries") return json({ summaries: [] });
      if (path === "/matches/engine-test/wicket-alerts/key") return json({ publicKey: null });
      if (path === "/matches/engine-test/leaderboard") {
        return json({ leaderboard: [{ rank: 1, userId: user.id, name: user.name, points: 10 }] });
      }
      if (path === "/matches/engine-test/chat" && req.method() === "GET") return json({ messages: [message] });
      if (req.method() === "POST" && req.headers().authorization === `Bearer ${token}`) {
        const body = req.postDataJSON();
        if (path === "/matches/engine-test/predictions") {
          api.submissions.push(body);
          return json({ prediction: { ...body, status: "pending", id: "pick" } }, 201);
        }
        if (path === "/matches/engine-test/chat") {
          if (body.message === "rejected") return json({ error: { message: "Please keep chat respectful." } }, 422);
          const saved = { ...message, id: "second", userId: user.id, name: user.name, message: body.message };
          api.sockets.at(-1)?.send(JSON.stringify(saved));
          return json(saved, 201);
        }
        if (path === "/matches/engine-test/ask") return json({ answer: "Innings 1: 4/0." });
      }
      errors.push(`Unexpected request: ${req.method()} ${path}`);
      await route.abort();
    });
    await use(api);
    expect(errors).toEqual([]);
  }, { auto: true }],
});

export { expect };

export function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

export async function openMatch(page: Page) {
  await page.goto("/matches/engine-test");
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(page.getByText(ball.commentary)).toBeAttached();
}

export async function signIn(page: Page) {
  await button(page, "Sign in").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email").fill(user.email);
  await dialog.getByLabel("Password", { exact: true }).fill("test-password");
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(button(page, "Your account, Asha")).toBeVisible();
}
