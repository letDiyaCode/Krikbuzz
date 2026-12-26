import { chromium, type Page } from "@playwright/test";
import { ball, expect, openMatch, signIn, test } from "./fixtures";

async function controlled(page: Page) {
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}

test("install metadata and versioned shell cache contain only public assets", async ({ page, request }) => {
  await openMatch(page);
  await controlled(page);
  const href = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(href).toBe("/manifest.webmanifest");
  const manifest = await (await request.get(href!)).json();
  expect(manifest).toMatchObject({ name: "Krikbuzz Live", start_url: "/", display: "standalone", scope: "/" });
  for (const size of [192, 512]) {
    const icon = manifest.icons.find((item: { sizes: string }) => item.sizes === `${size}x${size}`);
    const data = await (await request.get(icon.src)).body();
    expect([data.readUInt32BE(16), data.readUInt32BE(20)]).toEqual([size, size]);
  }
  await signIn(page);
  const saved = await page.evaluate(async () => {
    const keys = await caches.keys();
    const urls = (await Promise.all(keys.map(async name => (await caches.open(name)).keys())))
      .flat().map(req => new URL(req.url).pathname);
    return { keys, urls, local: JSON.stringify(localStorage) };
  });
  expect(saved.keys).toEqual(["krikbuzz-shell-v3"]);
  expect(saved.urls.sort()).toEqual(["/icon-180.png", "/icon-192.png", "/icon-512.png", "/manifest.webmanifest", "/offline.html"]);
  expect(saved.local).toContain("Mumbai vs Delhi");
  expect(saved.local).not.toMatch(/Bearer|token|fixture|Asha|example.test|Great start|commentary|strikerId/i);
});

test("offline navigation uses the last socket score and refreshes when connectivity returns", async ({ api, page, context }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await openMatch(page);
  await controlled(page);
  api.sockets[0].send(JSON.stringify({
    ...ball, seq: 2, delivery: { ...ball.delivery, deliveryInOver: 2 },
    scoreAfter: { ...ball.scoreAfter, runs: 8, legalBalls: 2 },
  }));
  await expect(page.getByRole("region", { name: "Scoreboard" })).toContainText("8/0");
  await context.setOffline(true);
  await expect(page.getByText("Last known score", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Saved scorecards" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Offline");
  await expect(page.getByRole("article")).toContainText("8/0 · 0.2 ov");
  await expect(page.getByRole("article")).toContainText("Saved ");
  await expect(page.getByText("Live", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.route("**/api/matches", route => route.fulfill({ json: { matches: [{
    id: "engine-test", title: "Mumbai vs Delhi", homeTeamId: "mumbai", awayTeamId: "delhi",
    status: "LIVE", currentCycle: 1, currentInnings: 1, oversLimit: 20, lastSeq: 3,
    innings: [{ battingTeamId: "mumbai", runs: 12, wickets: 0, legalBalls: 3 }],
  }] } }));
  await context.setOffline(false);
  await expect(page.getByRole("region", { name: "Scoreboard" })).toContainText("12/0");
  await context.setOffline(true);
  await page.goto("/");
  await expect(page.getByRole("article")).toContainText("12/0 · 0.3 ov");
});

test("offline fallback isolates matches and handles cleared storage", async ({ context, page }) => {
  await openMatch(page);
  await controlled(page);
  await context.setOffline(true);
  await page.goto("/matches/missing");
  await expect(page.getByRole("article")).toContainText("No saved scorecard for this match");
  await expect(page.getByText("Mumbai vs Delhi")).toHaveCount(0);
  await page.getByText("All saved matches").click();
  await expect(page.getByRole("article")).toContainText("Mumbai vs Delhi");
  await expect(page).toHaveURL("/");
  await page.getByRole("link", { name: "Mumbai vs Delhi" }).click();
  await expect(page).toHaveURL("/matches/engine-test");
  await expect(page.getByRole("article")).toContainText("4/0");
  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("link", { name: "All saved matches" })).toBeHidden();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByRole("article")).toContainText("No scorecards saved yet");
});

test("activation retires obsolete shell caches without touching other storage", async ({ page }) => {
  // Load a static document first, before the React shell registers the worker.
  await page.goto("/offline.html");
  await page.evaluate(async () => {
    await caches.open("krikbuzz-shell-v1");
    await caches.open("other-app");
  });
  await openMatch(page);
  await controlled(page);
  expect((await page.evaluate(() => caches.keys())).sort()).toEqual(["krikbuzz-shell-v3", "other-app"]);
});

test("Chrome reports an installable app in a regular profile", async ({ baseURL, channel }) => {
  // Default Playwright contexts use incognito mode, where Chrome disables installation.
  const profile = await chromium.launchPersistentContext("", { channel, baseURL });
  try {
    const page = await profile.newPage();
    await page.route("**/api/sportscore", route => route.fulfill({ json: { matches: [] } }));
    await page.goto("/");
    await controlled(page);
    const chrome = await profile.newCDPSession(page);
    const { installabilityErrors } = await chrome.send("Page.getInstallabilityErrors");
    expect(installabilityErrors).toEqual([]);
  } finally {
    await profile.close();
  }
});

test("install fits in the header and opens the browser prompt", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Test Series Australia vs New Zealand")).toBeVisible();
  const header = page.locator(".topbar");
  const height = await header.evaluate(el => el.clientHeight);
  await page.evaluate(() => {
    const offer = Object.assign(new Event("beforeinstallprompt"), {
      prompt: async () => { document.title = "Install prompt opened"; },
    });
    window.dispatchEvent(offer);
  });
  const install = header.getByRole("button", { name: "Install Krikbuzz" });
  await expect(install).toBeVisible();
  expect(await header.evaluate(el => el.clientHeight)).toBe(height);
  await expect(page.locator(".app-notice")).toHaveCount(0);
  for (const width of [320, 375, 414, 1024, 1440]) {
    await page.setViewportSize({ width, height: 720 });
    expect(await header.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
    await expect(install).toBeInViewport();
  }
  await install.click();
  await expect(page).toHaveTitle("Install prompt opened");
  await expect(install).toHaveCount(0);
});

test("old simulator bookmarks redirect and offline scores only show the real live fixture", async ({ page, context }) => {
  const paths: string[] = [];
  page.on("request", req => { if (req.url().includes("/api/matches")) paths.push(req.url()); });
  await page.goto("/matches/demo");
  await expect(page).toHaveURL("/live");
  await expect(page.getByText("Australia", { exact: true })).toBeVisible();
  await controlled(page);
  await page.evaluate(() => localStorage.setItem("krikbuzz:scorecards:v1", JSON.stringify([
    { id: "demo", title: "Mumbai vs Delhi", savedAt: Date.now(), teams: [] },
  ])));
  await context.setOffline(true);
  await page.goto("/matches/sportscore/test-live");
  await expect(page.getByRole("article")).toContainText("Australia vs New Zealand");
  await page.getByText("All saved matches").click();
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByText("Mumbai vs Delhi")).toHaveCount(0);
  expect(paths).toEqual([]);
});
