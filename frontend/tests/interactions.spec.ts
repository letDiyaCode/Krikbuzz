import { ball, button, expect, openMatch, signIn, test } from "./fixtures";

test("loading, failed requests, retry and empty filters give visible feedback", async ({ api, page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/matches", async route => {
    await pending;
    await route.fallback();
  }, { times: 1 });
  api.failListing = true;
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveText("Loading matches…");
  release();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Could not load matches.");
  api.failListing = false;
  await button(page, "Retry").click();
  await expect(page.getByText("Mumbai vs Delhi")).toBeVisible();
  await button(page, "Upcoming").click();
  await expect(page.getByText("No matches to show")).toBeVisible();
  await button(page, "Live").click();
  await expect(button(page, "Live")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Mumbai vs Delhi")).toBeVisible();
});

test("keyboard prediction submission stays locked until a new over starts", async ({ api, page }) => {
  await openMatch(page);
  await signIn(page);
  const submit = button(page, "Submit prediction");
  await expect(submit).toBeDisabled();
  await button(page, "6-10").focus();
  await page.keyboard.press("Space");
  await expect(button(page, "6-10")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(submit).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "Prediction saved" })).toHaveText("Prediction saved · 6-10 runs");
  await expect(submit).toHaveCount(0);
  expect(api.submissions).toEqual([{ innings: 1, over: 2, bucket: "6-10", cycleId: "c1" }]);
  const socket = api.sockets[0];
  for (let seq = 2; seq <= 6; seq++) {
    socket.send(JSON.stringify({
      ...ball, seq, delivery: { ...ball.delivery, deliveryInOver: seq, batRuns: 0, totalRuns: 0 },
      scoreAfter: { ...ball.scoreAfter, legalBalls: seq, runRate: 24 / seq }, commentary: null,
    }));
  }
  await expect(page.locator('[data-seq="6"]')).toBeVisible();
  await expect(submit).toHaveCount(0);
  socket.send(JSON.stringify({
    ...ball, seq: 7, over: 2, commentary: null,
    delivery: { ...ball.delivery, batRuns: 0, wides: 1, totalRuns: 1, legal: false },
    scoreAfter: { runs: 5, wickets: 0, legalBalls: 6, runRate: 5 },
  }));
  await expect(page.getByRole("heading", { name: "Predict over 3" })).toBeVisible();
  await expect(submit).toBeDisabled();
});

test("paused feed keeps the scoreboard live and reconnect resumes at the last sequence", async ({ api, page }) => {
  await openMatch(page);
  await button(page, "Pause feed").click();
  const socket = api.sockets[0];
  expect(new URL(socket.url()).searchParams.get("since")).toBe("1");
  const next = JSON.stringify({
    ...ball, seq: 2, delivery: { ...ball.delivery, deliveryInOver: 2 },
    scoreAfter: { ...ball.scoreAfter, runs: 8, legalBalls: 2 },
  });
  socket.send(next);
  socket.send(next);
  const board = page.getByRole("region", { name: "Scoreboard" });
  await expect(board.locator('[aria-live="polite"]')).toContainText("8/0");
  await expect(page.locator('[data-seq="2"]')).toHaveCount(0);
  await button(page, "Resume").click();
  await expect(page.locator('[data-seq="2"]')).toHaveCount(1);
  await socket.close({ code: 1012 });
  await expect.poll(() => api.sockets.length).toBe(2);
  expect(new URL(api.sockets[1].url()).searchParams.get("since")).toBe("2");
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
});

test("extended outage and manual retry preserve the last contiguous delivery", async ({ api, page }) => {
  await openMatch(page);
  const second = {
    ...ball, seq: 2, delivery: { ...ball.delivery, deliveryInOver: 2 },
    scoreAfter: { ...ball.scoreAfter, runs: 8, legalBalls: 2 },
  };
  api.sockets[0].send(JSON.stringify(second));
  await expect(page.locator('[data-seq="2"]')).toHaveCount(1);

  // Simulate failed handshakes before a socket can open. The listing stays unavailable.
  api.failListing = true;
  await page.evaluate(() => {
    let failures = 3;
    window.WebSocket = new Proxy(window.WebSocket, {
      construct(target, args) {
        if (failures-- > 0) throw new Error("Offline");
        return Reflect.construct(target, args);
      },
    });
  });
  await api.sockets[0].close({ code: 1012 });
  await expect(page.getByText("Connection lost.", { exact: false })).toBeVisible();
  await button(page, "Retry now").click();
  await expect.poll(() => api.sockets.length, { timeout: 15_000 }).toBe(2);
  expect(new URL(api.sockets[1].url()).searchParams.get("since")).toBe("2");

  // A gap must trigger another replay without advancing the cursor.
  const third = {
    ...ball, seq: 3, delivery: { ...ball.delivery, deliveryInOver: 3 },
    scoreAfter: { ...ball.scoreAfter, runs: 12, legalBalls: 3 },
  };
  const fourth = {
    ...ball, seq: 4, delivery: { ...ball.delivery, deliveryInOver: 4 },
    scoreAfter: { ...ball.scoreAfter, runs: 16, legalBalls: 4 },
  };
  api.sockets[1].send(JSON.stringify(fourth));
  await expect.poll(() => api.sockets.length).toBe(3);
  expect(new URL(api.sockets[2].url()).searchParams.get("since")).toBe("2");
  for (const event of [second, third, fourth]) api.sockets[2].send(JSON.stringify(event));
  for (const seq of [2, 3, 4]) await expect(page.locator(`[data-seq="${seq}"]`)).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Scoreboard" })).toContainText("16/0");
});

test("mobile chat announces moderation, deduplicates echo and preserves the session across panels", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await openMatch(page);
  await signIn(page);
  await button(page, "Chat").click();
  const message = page.getByLabel("Chat message");
  await message.fill("rejected");
  await message.press("Enter");
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Please keep chat respectful.");
  const log = page.getByRole("log", { name: "Fan chat" });
  await expect(log).not.toContainText("rejected");
  await message.fill("That was close!");
  await message.press("Enter");
  await expect(message).toHaveValue("");
  await expect(log.getByText("That was close!")).toHaveCount(1);
  await button(page, "Ask AI").click();
  await page.getByLabel("Ask the Match").fill("What is the score?");
  await button(page, "Ask question").click();
  await expect(page.getByRole("status").filter({ hasText: "Innings" })).toHaveText("Innings 1: 4/0.");
  await button(page, "Ranks").click();
  await expect(page.getByRole("cell", { name: "Asha (you)" })).toBeVisible();
  await button(page, "Your account, Asha").click();
  await button(page, "Sign out").click();
  await expect(button(page, "Sign in to predict")).toBeVisible();
});

test("the next match pick survives the final result and locks on the opening wide", async ({ api, page }) => {
  await page.route("**/api/matches", route => route.fulfill({ json: { matches: [{
    id: "demo", title: "Mumbai vs Delhi", homeTeamId: "mumbai", awayTeamId: "delhi",
    status: "LIVE", currentCycle: 1, currentInnings: 1, oversLimit: 1, lastSeq: 1,
    innings: [{ battingTeamId: "mumbai", number: 1, runs: 4, wickets: 0, legalBalls: 1 }],
  }] } }));
  await openMatch(page);
  await signIn(page);
  const socket = api.sockets[0];
  const nextPick = page.getByRole("heading", { name: "Next match · Predict over 1" });
  await expect(page.getByText("Predictions closed")).toBeVisible();
  for (let seq = 2; seq <= 6; seq++) {
    socket.send(JSON.stringify({
      ...ball, seq, commentary: null,
      delivery: { ...ball.delivery, deliveryInOver: seq, batRuns: 0, totalRuns: 0 },
      scoreAfter: { ...ball.scoreAfter, legalBalls: seq, runRate: 24 / seq },
    }));
  }
  await expect(page.getByRole("heading", { name: "Predict over 1", exact: true })).toBeVisible();
  const wide = { ...ball.delivery, batRuns: 0, wides: 1, totalRuns: 1, legal: false };
  socket.send(JSON.stringify({
    ...ball, seq: 7, innings: 2, commentary: null, delivery: wide,
    scoreAfter: { ...ball.scoreAfter, runs: 1, legalBalls: 0, runRate: 0 },
  }));
  await expect(nextPick).toBeVisible();
  await button(page, "0-5").click();
  await button(page, "Submit prediction").click();
  const saved = page.getByText("Prediction saved · 0-5 runs");
  await expect(saved).toBeVisible();
  expect(api.submissions).toEqual([{ cycleId: "c2", innings: 1, over: 1, bucket: "0-5" }]);
  socket.send(JSON.stringify({
    ...ball, seq: 8, innings: 2, delivery: { ...ball.delivery, deliveryInOver: 2 },
    scoreAfter: { ...ball.scoreAfter, runs: 5, runRate: 30 },
  }));
  await expect(page.getByText("Delhi won")).toBeVisible();
  await expect(saved).toBeVisible();
  socket.send(JSON.stringify({
    ...ball, seq: 9, cycleId: "c2", commentary: null, delivery: wide,
    scoreAfter: { ...ball.scoreAfter, runs: 1, legalBalls: 0, runRate: 0 },
  }));
  await expect(page.getByText("Predictions closed")).toBeVisible();
  await expect(saved).toHaveCount(0);
});

test("a completed innings shows three grounded highlights when the worker finishes", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.route("**/api/matches", route => route.fulfill({ json: { matches: [{
    id: "demo", title: "Mumbai vs Delhi", homeTeamId: "mumbai", awayTeamId: "delhi",
    status: "LIVE", currentCycle: 1, currentInnings: 2, oversLimit: 1, lastSeq: 6,
    innings: [{ battingTeamId: "mumbai", runs: 4, wickets: 0, legalBalls: 6 },
      { battingTeamId: "delhi", runs: 0, wickets: 0, legalBalls: 0 }],
  }] } }));
  let reads = 0;
  await page.route("**/api/matches/demo/summaries", route => {
    const ready = ++reads > 1;
    return route.fulfill({ json: { summaries: [{
      cycle: 1, number: 1, battingTeamId: "mumbai", runs: 4, wickets: 0,
      status: ready ? "ready" : "pending", source: ready ? "gemini" : null,
      highlights: ready ? [
        { category: "batting", text: "Mumbai:1 scored 4 runs." },
        { category: "partnership", text: "The opening pair added 4 runs." },
        { category: "bowling", text: "Delhi:7 bowled 5 dot balls." },
      ] : [],
    }] } });
  });
  await openMatch(page);
  const panel = page.getByRole("region", { name: "Innings highlights" });
  await expect(panel).toContainText("Preparing highlights");
  await panel.locator("summary").click();
  await expect(panel).toContainText("AI highlights", { timeout: 8000 });
  await expect(panel.getByRole("listitem")).toHaveCount(3);
  await expect(panel).toContainText("Delhi:7 bowled 5 dot balls.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});
