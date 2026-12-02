// Starts the real API server for browser and QA tests, robust on a loaded machine: waits up to
// WEXMIRA_TEST_START_MS (default 90 s) for "Wexmira on", drains stderr (a full pipe would stall the server)
// and retries on a new port when the first try times out or the port was taken in the meantime.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const START_MS = Number(process.env.WEXMIRA_TEST_START_MS) || 90_000;

export const freePort = () =>
  new Promise((ok) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

function once(dbUrl, env, port) {
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["--experimental-sqlite", "--no-warnings", join(root, "apps/api/dist/server.js")], {
    env: { ...process.env, PORT: String(port), WEXMIRA_DB_URL: dbUrl, WEXMIRA_BASE_URL: base, WEXMIRA_SECRET: "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let errText = "";
  server.stderr.on("data", (d) => (errText = (errText + String(d)).slice(-2000)));
  return new Promise((ok, fail) => {
    const t = setTimeout(() => {
      server.kill();
      fail(Object.assign(new Error(`server did not start within ${START_MS / 1000} s${errText ? `: ${errText.trim()}` : ""}`), { retry: true }));
    }, START_MS);
    server.stdout.on("data", (d) => {
      if (String(d).includes("Wexmira on")) {
        clearTimeout(t);
        ok({ server, base, port });
      }
    });
    server.on("exit", (code) => {
      clearTimeout(t);
      fail(Object.assign(new Error(`server exited ${code}${errText ? `: ${errText.trim()}` : ""}`), { retry: /EADDRINUSE/.test(errText) }));
    });
  });
}

/** Spawn the server on a free port with this database; env is added to its environment. */
export async function spawnServer(dbUrl, env = {}) {
  try {
    return await once(dbUrl, env, env.PORT ? Number(env.PORT) : await freePort());
  } catch (e) {
    if (!e.retry) throw e;
    return await once(dbUrl, env, await freePort());
  }
}
