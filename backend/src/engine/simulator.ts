import { ensureDemoMatch } from "../database/demo.js";
import { getPrisma } from "../database/prisma.js";
import { persistDelivery } from "./persistence.js";

const INTERVAL_MS = 2000;

// Schedule only after the previous attempt settles, including during retries.
export class Simulator {
  private running = false;
  private timer?: NodeJS.Timeout;
  private pending?: Promise<void>;

  constructor(private readonly tick: () => Promise<void>) {}

  start() {
    if (this.running) return;
    this.running = true;
    if (!this.pending) this.run();
  }

  async stop() {
    this.running = false;
    clearTimeout(this.timer);
    await this.pending;
  }

  private run() {
    const started = performance.now();
    this.pending = Promise.resolve()
      .then(this.tick)
      .catch((error: unknown) => {
        console.error("Demo delivery failed, retrying", error instanceof Error ? error.name : "Unknown");
      })
      .finally(() => {
        this.pending = undefined;
        if (this.running) {
          const elapsed = performance.now() - started;
          this.timer = setTimeout(() => this.run(), Math.max(100, INTERVAL_MS - elapsed));
        }
      });
  }
}

let initialized = false;
export const demoSimulator = new Simulator(async () => {
  if (!initialized) {
    await ensureDemoMatch(getPrisma());
    initialized = true;
  }
  try {
    await persistDelivery("demo");
  } catch (error) {
    initialized = false;
    throw error;
  }
});
