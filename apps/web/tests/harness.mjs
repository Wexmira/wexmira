/**
 * Shared set-up for browser tests: the real server (apps/api + the built web
 * app) on a temporary SQLite file, and the installed Chrome or Edge driven by
 * playwright-core. With WEXMIRA_SHOTS=<dir> shot() saves screenshots.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../../../", import.meta.url));
const browserPath = [
  process.env.WEXMIRA_CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((p) => p && existsSync(p));
export const skip = !browserPath ? "no Chrome/Edge found (set WEXMIRA_CHROME)" : !existsSync(join(root, "apps/web/dist/index.html")) ? "web app not built (npm run build:web)" : false;

export const freePort = () =>
  new Promise((ok) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

/** Start the server and a browser page. env is added to the server's environment. */
export async function startUi(env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "wx-ui-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ["--experimental-sqlite", "--no-warnings", join(root, "apps/api/dist/server.js")], {
    env: { ...process.env, PORT: String(port), WEXMIRA_DB_URL: `sqlite:${join(dir, "ui.db")}`, WEXMIRA_BASE_URL: base, WEXMIRA_SECRET: "", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((ok, fail) => {
    const t = setTimeout(() => fail(new Error("server did not start")), 20_000);
    server.stdout.on("data", (d) => String(d).includes("Wexmira on") && (clearTimeout(t), ok()));
    server.on("exit", (code) => fail(new Error(`server exited ${code}`)));
  });
  const { chromium } = await import("playwright-core");
  const shots = process.env.WEXMIRA_SHOTS;
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: shots ? 1.5 : 1 });
  page.on("dialog", (d) => void d.accept());

  return {
    base,
    browser,
    page,
    /** Call an API route with the page's session cookie. */
    inPage: (method, path, body) =>
      page.evaluate(
        async ([m, p, b]) => {
          const r = await fetch(p, { method: m, headers: b ? { "content-type": "application/json" } : {}, body: b ? JSON.stringify(b) : undefined });
          return { status: r.status, body: await r.json().catch(() => null) };
        },
        [method, path, body],
      ),
    async shot(name, target = page) {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await page.waitForTimeout(200);
      await target.screenshot({ path: join(shots, `web-${name}.png`) });
    },
    /** First-run admin, signed in on the page. */
    async signInAdmin(email = "dinuka@example.com", password = "wexmira-admin-1") {
      await page.goto(base);
      await page.getByRole("heading", { name: "Create the admin account" }).waitFor();
      await page.getByLabel("Email", { exact: true }).fill(email);
      await page.getByLabel("Name").fill("Dinuka");
      await page.getByLabel("Password", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Create admin and sign in" }).click();
      await page.getByRole("heading", { name: "Surveys" }).waitFor();
    },
    async stop() {
      await browser.close();
      if (server.exitCode === null) await new Promise((ok) => (server.once("exit", ok), server.kill()));
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
