import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";

export async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

// Only interrupt our own ephemeral broker. Never stop or flush a configured Redis service.
export async function broker(port) {
  const child = spawn(process.env.REDIS_SERVER || "redis-server", [
    "--bind", "127.0.0.1", "--port", String(port), "--save", "", "--appendonly", "no",
  ], { stdio: ["ignore", "pipe", "inherit"] });
  await once(child, "spawn");
  const lines = createInterface({ input: child.stdout });
  for await (const line of lines) {
    if (line.includes("Ready to accept connections")) {
      child.stdout.resume();
      return async () => {
        const exited = once(child, "exit");
        child.kill("SIGTERM");
        await exited;
      };
    }
  }
  throw new Error("Test Redis exited before accepting connections");
}
