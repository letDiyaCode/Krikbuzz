import type { Page } from "@playwright/test";
import { ball, button, expect, openMatch, signIn, test } from "./fixtures";

async function speech(page: Page, prefixed = false) {
  await page.addInitScript(prefix => {
    class Recognition {
      onresult?: (event: object) => void;
      onerror?: (event: object) => void;
      onend?: () => void;
      start() {
        sessionStorage.setItem("mic", "on");
        const receive = (event: Event) => {
          const { text, final, error } = (event as CustomEvent).detail;
          if (error) this.onerror?.({ error });
          else this.onresult?.({ results: [{ isFinal: final, 0: { transcript: text } }] });
          if (error || final) this.onend?.();
        };
        window.addEventListener("recognize", receive);
      }
      abort() {
        sessionStorage.setItem("mic", "off");
        this.onend?.();
      }
    }
    Object.defineProperty(window, "SpeechRecognition", { value: prefix ? undefined : Recognition });
    Object.defineProperty(window, "webkitSpeechRecognition", { value: prefix ? Recognition : undefined });
    Object.defineProperty(window, "speechSynthesis", { value: {
      speak(line: SpeechSynthesisUtterance) { sessionStorage.setItem("spoken", line.text); },
      cancel() { sessionStorage.removeItem("spoken"); },
    } });
  }, prefixed);
}

function recognize(page: Page, text: string, final = true, error?: string) {
  return page.evaluate(detail => window.dispatchEvent(new CustomEvent("recognize", { detail })), { text, final, error });
}

async function openAsk(page: Page) {
  await openMatch(page);
  await signIn(page);
  await button(page, "Ask AI").click();
  return page.getByLabel("Ask the Match");
}

test("review final speech before submission and read only the returned answer", async ({ page, api }) => {
  const questions: string[] = [];
  await page.route("**/api/matches/engine-test/ask", route => {
    const req = route.request();
    expect(req.headers().authorization).toContain("Bearer ");
    questions.push(req.postDataJSON().question);
    return route.fallback();
  });
  await page.setViewportSize({ width: 320, height: 700 });
  await speech(page);
  const input = await openAsk(page);
  expect(await page.evaluate(() => sessionStorage.getItem("mic"))).toBeNull();
  await button(page, "Listen to spoken commentary").click();
  const spoken = () => page.evaluate(() => sessionStorage.getItem("spoken"));
  await expect.poll(spoken).toBe(ball.commentary);
  await button(page, "Speak question").click();
  await expect.poll(spoken).toBeNull();
  await recognize(page, "What is", false);
  await expect(input).toHaveValue("");
  await expect(button(page, "Ask question")).toBeDisabled();
  await recognize(page, " What is the run rate? ");
  await expect(input).toHaveValue("What is the run rate?");
  await expect(input).toBeFocused();
  expect(questions).toEqual([]);
  await input.fill("What is the score?");
  await button(page, "Ask question").click();
  await expect(page.getByText("Innings 1: 4/0.")).toBeVisible();
  expect(questions).toEqual(["What is the score?"]);
  expect(await spoken()).toBeNull();
  await button(page, "Read answer aloud").click();
  await expect.poll(spoken).toBe("Innings 1: 4/0.");
  api.sockets[0].send(JSON.stringify({ ...ball, seq: 2, commentary: "A dot ball." }));
  await expect(page.getByRole("region", { name: "Scoreboard" })).toBeVisible();
  await button(page, "Feed").click();
  await expect(page.getByText("A dot ball.")).toBeVisible();
  await expect.poll(spoken).toBeNull();
  api.sockets[0].send(JSON.stringify({ ...ball, seq: 3, commentary: "A single." }));
  await expect.poll(spoken).toBe("A single.");
  await button(page, "Ask AI").click();
  await button(page, "Read answer aloud").click();
  await button(page, "Stop reading").click();
  await expect.poll(spoken).toBeNull();
});

test("prefixed recognition handles denial, no result, cancellation and late transcripts", async ({ page }) => {
  await speech(page, true);
  const input = await openAsk(page);
  await input.fill("My draft");
  const start = button(page, "Speak question");
  await start.click();
  await recognize(page, "", true, "not-allowed");
  await expect(page.getByText(/Microphone access denied/)).toBeVisible();
  await start.click();
  await recognize(page, "", true, "network");
  await expect(page.getByText(/Voice input lost its connection/)).toBeVisible();
  await start.click();
  await recognize(page, "   ");
  await expect(page.getByText(/No clear question heard/)).toBeVisible();
  await start.click();
  await button(page, "Cancel listening").click();
  await recognize(page, "Late result");
  await expect(input).toHaveValue("My draft");
  await start.click();
  await button(page, "Chat").click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("mic"))).toBe("off");
  await button(page, "Ask AI").click();
  await expect(input).toHaveValue("My draft");
  await start.click();
  await recognize(page, "What is the score?");
  await expect(input).toHaveValue("What is the score?");
});

test("unsupported voice APIs leave typed questions and text answers usable", async ({ page }) => {
  await page.addInitScript(() => {
    for (const key of ["SpeechRecognition", "webkitSpeechRecognition", "speechSynthesis"]) {
      Object.defineProperty(window, key, { value: undefined });
    }
  });
  const input = await openAsk(page);
  await button(page, "Speak question").click();
  await expect(page.getByText(/Voice input is unavailable/)).toBeVisible();
  await input.fill("What is the score?");
  await button(page, "Ask question").click();
  await button(page, "Read answer aloud").click();
  await expect(page.getByText(/Reading aloud is unavailable/)).toBeVisible();
  await expect(page.getByText("Innings 1: 4/0.")).toBeVisible();
});
