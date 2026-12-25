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
