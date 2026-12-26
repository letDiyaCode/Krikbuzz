import type { Page } from "@playwright/test";
import { button, expect, test } from "./fixtures";

const screens = [
  [320, 568], [375, 812], [430, 932], [768, 1024], [1024, 768], [1280, 800], [1440, 900],
];

async function checkLayout(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  const overflow = await page.evaluate(() => {
    const elements = document.querySelectorAll("html, main, dialog[open], .card, .panel-switch, .scoreboard");
    return Array.from(elements).filter(el => el.scrollWidth > el.clientWidth + 1)
      .map(el => el.tagName + "." + el.className);
  });
  expect(overflow).toEqual([]);
  const nav = page.getByRole("navigation");
  const { width, height } = page.viewportSize()!;
  const bounds = (await nav.boundingBox())!;
  if (width < 1024) expect(bounds.y + bounds.height).toBeCloseTo(height, 0);
  else expect(bounds.y).toBeLessThan(10);
  const targets = await nav.getByRole("link").evaluateAll(links =>
    links.map(l => Math.min(l.clientHeight, l.clientWidth)));
  expect(targets).toHaveLength(3);
  expect(Math.min(...targets)).toBeGreaterThanOrEqual(44);
}

for (const [width, height] of screens) {
  test.describe(`${width}×${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: width < 1024 });
    test("dashboard, match panels and leaderboard fit the viewport", async ({ page }) => {
      await page.goto("/");
      await expect(page.getByText("Test Series Australia vs New Zealand")).toBeVisible();
      await checkLayout(page);
      await expect(page.getByRole("heading", { name: "Matches", exact: true })).toBeInViewport();
      await expect(page.getByText("228/10")).toBeInViewport();
      await button(page, "Sign in").click();
      await button(page, "New here? Create account").click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await checkLayout(page);
      await page.keyboard.press("Escape");

      await page.getByRole("link", { name: /Live matches/ }).click();
      await expect(page.getByRole("heading", { name: "Live matches" })).toBeVisible();
      await checkLayout(page);
      await expect(page.getByText("Mumbai vs Delhi")).toHaveCount(0);
      await expect(page.getByText("Test Series Australia vs New Zealand")).toBeVisible();
      await page.goto("/matches/engine-test");
      await expect(page.getByText("Connected", { exact: true })).toBeVisible();
      await checkLayout(page);
      const feed = page.getByRole("heading", { name: "Ball by ball" });
      await expect(feed).toBeVisible();
      await button(page, "Chat").click();
      await expect(page.getByText("Great start!")).toBeVisible();
      await expect(feed).toBeVisible({ visible: width >= 768 });
      await checkLayout(page);
      await button(page, "Ask AI").click();
      await expect(page.getByLabel("Ask the Match")).toBeVisible();
      await checkLayout(page);
      await button(page, "Ranks").click();
      await expect(page.getByRole("table")).toBeVisible();
      await checkLayout(page);
      await page.getByRole("link", { name: "Leaderboard" }).click();
      await expect(page.getByRole("heading", { name: "Leaderboard" })).toBeVisible();
      await expect(page.getByRole("cell", { name: "Asha" })).toBeVisible();
      await checkLayout(page);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const bottom = await page.getByRole("table").evaluate(table => table.getBoundingClientRect().bottom);
      const nav = (await page.getByRole("navigation").boundingBox())!;
      expect(bottom).toBeLessThanOrEqual(width < 1024 ? nav.y : height);
    });
  });
}
