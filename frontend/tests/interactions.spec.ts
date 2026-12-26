import { ball, button, expect, openMatch, signIn, test } from "./fixtures";

test("loading, failed requests, retry and empty filters give visible feedback", async ({ api, page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/sportscore", async route => {
    await pending;
    await route.fallback();
  }, { times: 1 });
  api.failListing = true;
  await page.goto("/");
  await expect(page.getByRole("status").filter({ hasText: "Loading SportScore…" })).toBeVisible();
  release();
  await expect(page.getByText("SportScore unavailable")).toBeVisible();
  api.failListing = false;
  await button(page, "Refresh matches").click();
  await expect(page.getByText("Test Series Australia vs New Zealand")).toBeVisible();
  await button(page, "Upcoming").click();
  await expect(page.getByText("No SportScore matches in this view.")).toBeVisible();
  await button(page, "Live").click();
  await expect(button(page, "Live")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Mumbai vs Delhi")).toHaveCount(0);
  await expect(page.getByText("Test Series Australia vs New Zealand")).toBeVisible();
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
    id: "engine-test", title: "Mumbai vs Delhi", homeTeamId: "mumbai", awayTeamId: "delhi",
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
    id: "engine-test", title: "Mumbai vs Delhi", homeTeamId: "mumbai", awayTeamId: "delhi",
    status: "LIVE", currentCycle: 1, currentInnings: 2, oversLimit: 1, lastSeq: 6,
    innings: [{ battingTeamId: "mumbai", runs: 4, wickets: 0, legalBalls: 6 },
      { battingTeamId: "delhi", runs: 0, wickets: 0, legalBalls: 0 }],
  }] } }));
  let reads = 0;
  await page.route("**/api/matches/engine-test/summaries", route => {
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

test("SportScore stays separate from the simulator and shows coverage gaps", async ({ page }) => {
  const game = {
    id: "australia-vs-new-zealand-1798241400000", time: "2026-12-25T23:30:00Z",
    competition: "Test Series Australia vs New Zealand", status: "live",
    teams: [{ name: "Australia", score: "228/10" }, { name: "New Zealand", score: "275/6" }],
  };
  await page.route("**/api/sportscore", route => route.fulfill({ json: { matches: [game], partial: false } }));
  await page.route("**/api/sportscore/" + game.id, route => route.fulfill({
    json: { game, venue: "Melbourne Cricket Ground", innings: [], commentary: [] },
  }));
  await page.goto("/");
  await expect(page.getByText("Mumbai vs Delhi")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Powered by SportScore" })).toHaveAttribute("href", "https://sportscore.com/");
  await button(page, "Match details & scorecard").click();
  await expect(page.getByText(/Melbourne Cricket Ground/)).toBeVisible();
  await expect(page.getByText("Ball-by-ball commentary unavailable.")).toBeVisible();
  await button(page, "Upcoming").click();
  await expect(page.getByText(/Melbourne Cricket Ground/)).toHaveCount(0);
});

test("SportScore displays supplied deliveries even without a player scorecard", async ({ page }) => {
  const game = {
    id: "canterbury-kings-vs-otago-volts-1798341600000", time: "2026-12-27T03:20:00Z",
    competition: "Super Smash", status: "finished",
    teams: [{ name: "Otago Volts", score: "176/8" }, { name: "Canterbury Kings", score: "177/3" }],
  };
  await page.route("**/api/sportscore", route => route.fulfill({ json: { matches: [game], partial: false } }));
  await page.route("**/api/sportscore/" + game.id, route => route.fulfill({
    json: { game, innings: [], commentary: [{ inning: 1, team: "Otago Volts", overs: [
      { over: 1, runs: 4, balls: [1,0,1,1,1,0].map((runs,i) => ({ ball: i+1, runs })) },
    ] }] },
  }));
  await page.goto("/");
  await button(page, "Completed").click();
  await button(page, "Match details & scorecard").click();
  await page.getByText("Ball by ball · Otago Volts · Innings 1").click();
  await expect(page.getByText("Over 1 · 4 runs")).toBeVisible();
  await expect(page.getByRole("region", { name: "SportScore cricket" }).locator("ol li")).toHaveCount(6);
});

test("Live matches shows only active play and clears the game at stumps", async ({ page }) => {
  let status = "live";
  const game = {
    id: "test-match", time: "2026-12-25T23:30:00Z", competition: "Test Series",
    teams: [{ name: "Australia" }, { name: "New Zealand" }],
  };
  await page.route("**/api/sportscore", route => route.fulfill({ json: {
    partial: false, matches: [{ ...game, status }, { ...game, id: "paused", status: "inactive", label: "End of day" }],
  } }));
  await page.goto("/live");
  await expect(page.getByText("Australia")).toHaveCount(1);
  await expect(page.getByText("Mumbai vs Delhi")).toHaveCount(0);
  await expect(page.getByText("End of day")).toHaveCount(0);
  status = "inactive";
  await button(page, "Refresh matches").click();
  await expect(page.getByText("No matches in play right now.")).toBeVisible();
  await expect(page.getByText("Australia")).toHaveCount(0);
});

test("format counts and sections include only active games and recent results", async ({ page }) => {
  const matches = [
    ["Test Series Australia vs New Zealand", "live"],
    ["T20 Series India vs. Sri Lanka", "finished"],
    ["Super Smash", "live"],
    ["ODI Series", "finished"],
    ["Vijay Hazare Trophy", "finished"],
    ["Test Series on break", "inactive"],
    ["Big Bash League", "upcoming"],
  ].map(([competition, status], id) => ({ id: String(id), competition, status, teams: [], time: "2026-12-27T13:30:00Z" }));
  await page.route("**/api/sportscore", route => route.fulfill({ json: { matches, partial: false } }));
  await page.goto("/live");
  const options = page.getByRole("group", { name: "Cricket format" });
  await expect(options.locator("button")).toHaveText(["All5", "T202", "ODI1", "Test1"]);
  await options.locator("button").filter({ hasText: "T20" }).click();
  await expect(page.locator(".card strong")).toHaveText(["Super Smash", "T20 Series India vs. Sri Lanka"]);
  await options.locator("button").filter({ hasText: "ODI" }).click();
  await expect(page.getByText("No matches in play right now.")).toBeVisible();
  await expect(page.locator(".card strong")).toHaveText(["ODI Series"]);
  await options.locator("button").filter({ hasText: "Test" }).click();
  await expect(page.locator(".card strong")).toHaveText(["Test Series Australia vs New Zealand"]);
  await button(page, "Refresh matches").click();
  await expect(options.locator("button").filter({ hasText: "Test" })).toHaveAttribute("aria-pressed", "true");
});

test("homepage refresh restores all fixtures with simultaneous live games first", async ({ page }) => {
  const matches = ["upcoming", "live", "finished", "live"].map((status, id) => ({
    id: String(id), status, competition: "Test Series " + id, teams: [], time: "2026-12-27T13:30:00Z",
  }));
  await page.route("**/api/sportscore", route => route.fulfill({ json: { matches, partial: false } }));
  await page.goto("/");
  const cards = page.locator(".card strong");
  const ordered = [1, 3, 0, 2].map(id => matches[id].competition);
  await expect(cards).toHaveText(ordered);
  await button(page, "Live").click();
  await expect(cards).toHaveText(ordered.slice(0, 2));
  await page.reload();
  await expect(cards).toHaveText(ordered);
  await button(page, "Upcoming").click();
  await button(page, "Refresh matches").click();
  await expect(cards).toHaveText(ordered);
});

test("dashboard format filters combine with match status and exclude the simulator", async ({ page }) => {
  const matches = [
    ["Test Series Australia vs New Zealand", "live"],
    ["Test Series South Africa vs England", "finished"],
    ["Big Bash League", "upcoming"],
  ].map(([competition, status], id) => ({ id: String(id), competition, status, teams: [], time: "2026-12-27T13:30:00Z" }));
  await page.route("**/api/sportscore", route => route.fulfill({ json: { matches, partial: false } }));
  await page.goto("/");
  const options = page.getByRole("group", { name: "Cricket format" });
  await page.getByRole("group", { name: "Match status" }).getByRole("button", { name: "All" }).click();
  await expect(options.locator("button")).toHaveText(["All3", "T201", "ODI0", "Test2"]);
  await options.getByRole("button", { name: /Test/i }).click();
  await expect(page.getByText("Mumbai vs Delhi")).toHaveCount(0);
  await expect(page.locator(".card strong")).toHaveText([matches[0].competition, matches[1].competition]);
  await button(page, "Live").click();
  await expect(page.locator(".card strong")).toHaveText([matches[0].competition]);
  await button(page, "Completed").click();
  await expect(page.locator(".card strong")).toHaveText([matches[1].competition]);
  await button(page, "Upcoming").click();
  await options.getByRole("button", { name: /T20/i }).click();
  await expect(page.locator(".card strong")).toHaveText(["Big Bash League"]);
});

test("real match centre opens from both lists and reloads without simulator data", async ({ page }) => {
  await page.route("**/api/sportscore/*/chat", route => route.fulfill({ json: { messages: [] } }));
  const game = {
    id: "australia-vs-new-zealand-1798241400000", time: "2026-12-25T23:30:00Z",
    competition: "Test Series Australia vs New Zealand", status: "live",
    teams: [{ name: "Australia", score: "228/10" }, { name: "New Zealand", score: "275/6" }],
  };
  await page.route("**/api/sportscore", route => route.fulfill({ json: { matches: [game], partial: false } }));
  await page.route("**/api/sportscore/" + game.id, route => route.fulfill({ json: {
    game, venue: "Melbourne Cricket Ground", commentary: [],
    innings: [{ inning: 1, batting: [{ name: "Travis Michael Head", runs: 48, balls: 68 }] }, { inning: 2 }],
  } }));
  await page.setViewportSize({ width: 320, height: 720 });
  for (const path of ["/", "/live"]) {
    await page.goto(path);
    await page.getByRole("region", { name: "SportScore cricket" }).getByRole("link", { name: "Match centre" }).click();
    await expect(page).toHaveURL("/matches/sportscore/" + game.id);
    await expect(page.getByRole("heading", { name: "Australia vs New Zealand" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Scoreboard" })).toContainText("275/6");
    await button(page, "Innings 1").click();
    await expect(page.getByText("Travis Michael Head")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await expect(page.getByText("Mumbai vs Delhi")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Powered by SportScore" })).toBeVisible();
  }
  await page.reload();
  await expect(page.getByText(/Melbourne Cricket Ground/)).toBeVisible();
  await page.route("**/api/sportscore/" + game.id, route => route.fulfill({
    status: 404, json: { error: { message: "No matching scorecard" } },
  }));
  await page.reload();
  await expect(page.getByText("No matching scorecard")).toBeVisible();
  await expect(page.getByRole("region", { name: "Scoreboard" })).toContainText("275/6");
});

test("only active games open the fan panels, feed, and recent overs", async ({ page }) => {
  const game = {
    id: "active", time: "2026-12-27T03:20:00Z", competition: "Super Smash", status: "live",
    label: "1st innings (home)", teams: [{ name: "Otago Volts", score: "4/0", innings: [
      { runs: 4, wickets: 0, overs: "1" },
    ] }, { name: "Canterbury Kings" }],
  };
  const matches = ["live", "finished", "upcoming", "inactive"].map(status =>
    ({ ...game, status, id: status === "live" ? game.id : status }));
  await page.route("**/api/sportscore", route => route.fulfill({ json: { matches, partial: false } }));
  await page.route("**/api/sportscore/active", route => route.fulfill({ json: {
    game, innings: [], commentary: [{ inning: 1, team: "Otago Volts", overs: [
      { over: 1, runs: 4, balls: [1,0,1,1,1,0].map((runs,i) => ({ ball: i+1, runs })) },
    ] }],
  } }));
  await page.route("**/api/sportscore/active/chat", route => route.fulfill({ json: { messages: [] } }));
  await page.route("**/api/sportscore/finished", route => route.fulfill({ json: { game: matches[1], innings: [], commentary: [] } }));
  await page.goto("/");
  const real = page.getByRole("region", { name: "SportScore cricket" });
  await expect(real.getByRole("link", { name: "Match centre" })).toHaveCount(1);
  await real.getByRole("link", { name: "Match centre" }).click();
  await expect(page.getByText("4.00")).toBeVisible();
  await expect(page.getByText("Start the conversation")).toBeVisible();
  await expect(page.getByText("Recent overs")).toHaveCount(0);
  await expect(page.locator(".delivery")).toHaveCount(6);
  await button(page, "Pause feed").click();
  await expect(button(page, "Resume")).toBeVisible();
  await button(page, "Ask AI").click();
  await expect(button(page, "Sign in to ask")).toBeVisible();
  await button(page, "Ranks").click();
  await expect(page.getByText(/No verified prediction scores yet/)).toBeVisible();
  await page.goto("/matches/sportscore/finished");
  await expect(page.getByText("Match centre is available during live play only.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Scoreboard" })).toHaveCount(0);
});

test("SportScore leaderboard and Ranks share the real fixture and allow a verified over pick", async ({ page }) => {
  const game = { id: "otago", status: "live", label: "1st innings (home)", competition: "Super Smash",
    teams: [{ name: "Otago Volts" }, { name: "Canterbury Kings" }], time: "2026-12-27T03:20:00Z" };
  const finished = { ...game, id: "prior", status: "finished", result: "India won by 17 runs", teams: [{ name: "India", score: "259/6" }, { name: "Sri Lanka", score: "242/10" }] };
  await page.route("**/api/sportscore", route => route.fulfill({ json: { matches: [game, finished], partial: false } }));
  await page.route("**/api/sportscore/otago", route => route.fulfill({ json: {
    game, innings: [], commentary: [], prediction: { innings: 1, over: 2, team: "Otago Volts" },
  } }));
  await page.route("**/api/sportscore/otago/chat", route => route.fulfill({ json: { messages: [] } }));
  await page.route("**/api/sportscore/otago/leaderboard", route => route.fulfill({ json: {
    leaderboard: [{ rank: 1, userId: "real-fan", name: "Otago fan", points: 13 }],
  } }));
  await page.route("**/api/sportscore/otago/my-picks", route => route.fulfill({ json: { innings: [], overs: [] } }));
  await page.route("**/api/sportscore/otago/predictions", route => route.fulfill({ status: 201, json: {} }));
  await page.goto("/leaderboard");
  const match = page.getByRole("combobox", { name: "Match" });
  await expect(match).toHaveValue("real:otago");
  await expect(page.getByRole("table")).toContainText("Otago fan");
  await match.selectOption("real:prior");
  const scores = page.getByRole("region", { name: "Match score" });
  await expect(scores).toContainText("259/6");
  await expect(scores).toContainText("242/10");
  await expect(scores).toContainText("India won by 17 runs");
  await expect(page.getByText(/No fans submitted predictions/)).toBeVisible();
  await expect(page.getByText("Open match centre")).toHaveCount(0);
  await expect(match.locator("option")).toHaveCount(2);
  await expect(page.getByText(/Simulator/)).toHaveCount(0);
  await match.selectOption("real:otago");
  await page.getByText("Open match centre").click();
  await signIn(page);
  await button(page, "6-10").click();
  const posted = page.waitForRequest(req => req.url().endsWith("/sportscore/otago/predictions") && req.method() === "POST");
  await button(page, "Submit prediction").click();
  expect((await posted).postDataJSON()).toEqual({ innings: 1, over: 2, bucket: "6-10" });
  await expect(page.getByText("Prediction saved · 6-10 runs")).toBeVisible();
  await button(page, "Ranks").click();
  await expect(page.getByRole("table")).toContainText("Otago fan");
});

test("score-only innings pick survives refresh and shows the final result", async ({ page }) => {
  const game = { id: "score-only", status: "live", label: "1st innings (home)", competition: "Test Series",
    teams: [{ name: "Australia" }, { name: "New Zealand" }], time: "2026-12-27T03:20:00Z" };
  const target = { team: "Australia", innings: 1, baseline: 306 };
  let saved = false;
  let finished = false;
  await page.route("**/api/sportscore/score-only", route => route.fulfill({ json: {
    game: { ...game, status: finished ? "finished" : "live" }, innings: [], commentary: [], inningsTarget: target,
  } }));
  await page.route("**/api/sportscore/score-only/chat", route => route.fulfill({ json: { messages: [] } }));
  await page.route("**/api/sportscore/score-only/my-picks", route => route.fulfill({ json: {
    innings: saved ? [{ ...target, choice: 1, points: finished ? 10 : null, finalRuns: finished ? 320 : null }] : [], overs: [],
  } }));
  await page.route("**/api/sportscore/score-only/innings-picks", route => {
    expect(route.request().postDataJSON()).toEqual({ ...target, choice: 1 });
    saved = true;
    return route.fulfill({ status: 201, json: {} });
  });
  await page.goto("/matches/sportscore/score-only");
  await signIn(page);
  await button(page, "316–335").click();
  await button(page, "Submit innings pick").click();
  await expect(page.getByText("Pending verification")).toBeVisible();
  finished = true;
  await page.reload();
  await expect(page.getByText(/Final score 320/)).toBeVisible();
  await expect(page.getByText("Correct · +10 pts")).toBeVisible();
});
