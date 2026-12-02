// Shared helpers for the QA web tests: start the real server on a temp SQLite file, tiny cookie-keeping client.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnServer } from "./server-start.mjs";

export const root = fileURLToPath(new URL("../../../", import.meta.url));

const freePort = () =>
  new Promise((ok) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

export async function startServer(extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "wx-qa-"));
  // Waits up to WEXMIRA_TEST_START_MS (default 90 s) and retries once on a new port (busy machine).
  const { server, base } = await spawnServer(`sqlite:${join(dir, "qa.db")}`, extraEnv);
  const stop = async () => {
    if (server.exitCode === null) await new Promise((ok) => (server.once("exit", ok), server.kill()));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  };
  return { base, dir, stop };
}

/** A tiny browser: keeps the session cookie, sends JSON. */
export function client(base) {
  let cookie = "";
  const c = async (method, path, body, headers = {}) => {
    const r = await fetch(base + path, {
      signal: AbortSignal.timeout(15_000),
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    });
    const set = r.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0].endsWith("=") ? "" : set.split(";")[0];
    const type = r.headers.get("content-type") ?? "";
    const data = type.includes("json") ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, body: data, headers: r.headers };
  };
  c.cookie = () => cookie;
  c.setCookie = (v) => (cookie = v);
  return c;
}
