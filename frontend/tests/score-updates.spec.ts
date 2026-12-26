import { button, expect, test } from "./fixtures";
import { createTracker, scoreUpdates, type CentreData } from "../src/lib/score-updates";

function sample(seconds: number, runs: number, wickets: number, overs: string): CentreData {
  return {
    updated: new Date(Date.UTC(2026, 11, 28, 5, 13, seconds)).toISOString(),
    game: {
      id: "live-test", competition: "Test Series Australia vs New Zealand",
      time: "2026-12-25T23:30:00Z", status: "live", label: "1st innings (away)",
      teams: [
        { name: "Australia", score: "228/10", innings: [{ runs: 228, wickets: 10, overs: "75.4" }] },
        { name: "New Zealand", score: runs + "/" + wickets, innings: [{ runs, wickets, overs }] },
      ],
    }, innings: [], commentary: [],
  };
}

test("snapshot arithmetic respects legal balls, corrections and innings boundaries", () => {
  const track = createTracker();
  const update = (data: CentreData) => scoreUpdates(track(data).points ?? []);
  expect(update(sample(1, 287, 7, "115.5"))[0].text).toBe("Score at first observation");
  expect(update(sample(2, 287, 7, "116"))[0].text).toBe("No runs added · 1 legal ball");
  expect(update(sample(3, 288, 7, "116"))[0].text).toBe("1 run added · legal ball count unchanged");
  expect(update(sample(4, 292, 8, "116.3"))[0].text).toBe("4 runs added, 1 wicket fell · 3 legal balls");
  expect(update(sample(5, 292, 8, "116.3"))).toHaveLength(4);
  expect(update(sample(2, 287, 7, "116"))[0].score).toBe("292/8");
  expect(update(sample(6, 291, 8, "116.3"))[0].text).toBe("Revised score");
  const next = sample(7, 291, 8, "116.3");
  next.game.teams[1].innings!.push({ runs: 3, wickets: 0, overs: "0.3" });
  expect(update(next)[0].text).toBe("First update for this innings");
});

test("live updates survive reloads, pause independently and speak only changed scores", async ({ page }) => {
  let current = sample(50, 275, 6, "112");
  const spoken: string[] = [];
  await page.exposeFunction("recordScore", (text: string) => { spoken.push(text); });
  await page.addInitScript(() => Object.defineProperty(window, "speechSynthesis", { value: {
    cancel() {},
    speak(line: SpeechSynthesisUtterance) {
      (window as Window & { recordScore?: (value: string) => void }).recordScore?.(line.text);
    },
  } }));
  await page.route("**/api/sportscore/live-test", route => route.fulfill({ json: current }));
  await page.route("**/api/sportscore/live-test/chat", route => route.fulfill({ json: { messages: [] } }));
  await page.clock.install();
  await page.goto("/matches/sportscore/live-test");
  await expect(page.getByText("Score at first observation")).toBeVisible();
  await button(page, "Listen to spoken commentary").click();
  await expect.poll(() => spoken.length).toBe(1);
  await button(page, "Pause feed").click();
  current = sample(140, 276, 6, "112.2");
  await page.clock.fastForward(31000);
  await expect(page.getByRole("region", { name: "Scoreboard" })).toContainText("276/6");
  await expect(page.locator(".delivery")).toHaveCount(1);
  await button(page, "Resume").click();
  await expect(page.locator(".delivery").first()).toContainText("1 run added · 2 legal balls");
  await expect.poll(() => spoken.at(-1)).toContain("1 run added. 2 legal balls");
  current = sample(170, 276, 6, "112.2");
  await page.clock.fastForward(31000);
  await expect(page.locator(".delivery")).toHaveCount(2);
  expect(spoken).toHaveLength(2);
  await page.reload();
  await expect(page.locator(".delivery")).toHaveCount(2);
  await expect(page.locator(".delivery").first()).toContainText("1 run added · 2 legal balls");
});
