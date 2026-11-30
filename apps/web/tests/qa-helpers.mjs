// Shared helpers for the QA web tests: start the real server on a temp SQLite file, tiny cookie-keeping client.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["--experimental-sqlite", "--no-warnings", join(root, "apps/api/dist/server.js")], {
    env: { ...process.env, PORT: String(port), WEXMIRA_DB_URL: `sqlite:${join(dir, "qa.db")}`, WEXMIRA_BASE_URL: base, WEXMIRA_SECRET: "", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((ok, fail) => {
    const t = setTimeout(() => fail(new Error("server did not start")), 20_000);
    server.stdout.on("data", (d) => String(d).includes("Wexmira on") && (clearTimeout(t), ok()));
    server.on("exit", (code) => fail(new Error(`server exited ${code}`)));
  });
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
