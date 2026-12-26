import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { button, expect, openMatch, signIn, test } from "./fixtures";

async function audit(page: Page, state: string) {
  await test.step(state, async () => {
    const { violations } = await new AxeBuilder({ page }).analyze();
    const issues = violations.flatMap(v => v.nodes.map(n => ({
      rule: v.id, element: n.target, message: n.failureSummary,
    })));
    expect.soft(issues, state).toEqual([]);
  });
}

for (const width of [320, 1280]) {
  test.describe(`Accessibility at ${width}px`, () => {
    test.use({ viewport: { width, height: 840 } });
    test("dashboard, authentication dialogs and standings in both themes", async ({ page }) => {
      test.setTimeout(60_000);
      await page.goto("/");
      await expect(page.getByText("Test Series Australia vs New Zealand")).toBeVisible();
      for (const theme of ["light", "dark"]) {
        if (theme === "dark") await button(page, "Use dark theme").click();
        await audit(page, theme + " dashboard");
        await button(page, "Sign in").click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await audit(page, theme + " login");
        await button(page, "New here? Create account").click();
        await expect(page.getByLabel("Display name")).toBeVisible();
        await audit(page, theme + " signup");
        await page.keyboard.press("Escape");
        await page.getByRole("link", { name: "Leaderboard" }).click();
        await expect(page.getByRole("table")).toBeVisible();
        await audit(page, theme + " standings");
        await page.getByRole("link", { name: "Dashboard", exact: true }).click();
        await expect(page.getByText("Test Series Australia vs New Zealand")).toBeVisible();
      }
    });

    test("authenticated match panels in both themes", async ({ page }) => {
      test.setTimeout(60_000);
      await openMatch(page);
      await signIn(page);
      for (const theme of ["light", "dark"]) {
        if (theme === "dark") await button(page, "Use dark theme").click();
        if (width < 768) await button(page, "Feed").click();
        await button(page, "0-5").click();
        await audit(page, theme + " feed and prediction selection");
        await button(page, "Chat").click();
        await page.getByLabel("Chat message").fill("Great over");
        await audit(page, theme + " chat");
        await button(page, "Ask AI").click();
        await button(page, "Who is the top scorer?").click();
        await audit(page, theme + " question form");
        await button(page, "Ranks").click();
        await expect(page.getByRole("table")).toBeVisible();
        await audit(page, theme + " match rankings");
      }
    });
  });
}

test("keyboard skip link, reduced motion, dialog focus and Escape", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Test Series Australia vs New Zealand")).toBeVisible();
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await expect(skip).toHaveCSS("outline-style", "solid");
  await expect(page.locator("html")).toHaveCSS("scroll-behavior", "auto");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  const trigger = button(page, "Sign in");
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Sign in" });
  await expect(dialog).toBeVisible();
  await expect(button(page, "Close")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Email")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("spoken commentary requires opt-in and stops when disabled", async ({ page }) => {
  const spoken: string[] = [];
  await page.exposeFunction("recordAudio", (value: string) => { spoken.push(value); });
  await page.addInitScript(() => {
    const record = (text: string) => (window as Window & { recordAudio?: (text: string) => void }).recordAudio?.(text);
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        speak: (line: SpeechSynthesisUtterance) => record(line.text),
        cancel: () => record("cancel"),
      },
    });
  });
  await openMatch(page);
  const listen = button(page, "Listen to spoken commentary");
  await expect(listen).toHaveAttribute("aria-pressed", "false");
  expect(spoken).toEqual([]);
  await listen.click();
  await expect.poll(() => spoken.at(-1)).toBe("Four through the covers!");
  const stop = button(page, "Stop audio commentary");
  await expect(stop).toHaveAttribute("aria-pressed", "true");
  await stop.click();
  await expect.poll(() => spoken.at(-1)).toBe("cancel");
  await expect(listen).toHaveAttribute("aria-pressed", "false");
});

test("missing speech support leaves the text feed available", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "speechSynthesis", { value: undefined });
  });
  await openMatch(page);
  await button(page, "Listen to spoken commentary").click();
  await expect(page.getByRole("status").filter({ hasText: "does not support" })).toBeVisible();
  await expect(page.getByText("Four through the covers!")).toBeVisible();
});
