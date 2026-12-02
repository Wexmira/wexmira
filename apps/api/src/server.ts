/**
 * Start the API and the email worker.
 * Env: PORT (8787), WEXMIRA_DB_URL (or the SQLite file WEXMIRA_DB), WEXMIRA_SECRET,
 * WEXMIRA_API_KEY, WEXMIRA_BASE_URL, WEXMIRA_WEB_DIR (built web app; default apps/web/dist).
 * Open the base URL in a browser: the first visit creates the admin account.
 */
import { dailyPrivacyJob, dbConfigFromEnv, emailOfficerAlerts, describeDb, replayErasureLedger, Secrets, Store } from "@wexmira/db";
import { MailWorker } from "@wexmira/mail";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";

const env = process.env;
const port = Number(env.PORT ?? 8787);
const db = dbConfigFromEnv(env);
const secrets = env.WEXMIRA_SECRET ? new Secrets(env.WEXMIRA_SECRET) : undefined;
const store = await Store.open(db, secrets);
store.env = env;
// WEXMIRA_BASE_URL, else Admin > Settings > General > Base URL (read at start), else localhost.
const baseUrl = (await store.setting<string>("general.baseUrl")) || `http://localhost:${port}`;
const webDir = env.WEXMIRA_WEB_DIR ?? fileURLToPath(new URL("../../web/dist", import.meta.url));
if (!existsSync(webDir)) console.warn(`[api] no web app at ${webDir}: run npm run build:web (the API still works)`);
const app = createApp({ store, baseUrl, webDir, env, ...(secrets ? { secrets } : {}), ...(env.WEXMIRA_API_KEY ? { apiKey: env.WEXMIRA_API_KEY } : {}) });

let worker: MailWorker | null = null;
if (env.WEXMIRA_SECRET) {
  worker = new MailWorker(store, { baseUrl });
  worker.start();
} else {
  console.warn("[api] WEXMIRA_SECRET not set: mail accounts and the email worker are disabled");
}

// GDPR: anyone erased stays erased even if rows came back (e.g. a database restored outside Wexmira).
await replayErasureLedger(store).catch((e) => console.error("[api] erasure ledger replay failed:", e));
// Retention purge and scheduled backups: checked every hour, each runs at most once a day.
// Deadline and security alerts go to privacy.officerEmail (each at most once a day).
const privacyJob = () =>
  void dailyPrivacyJob(store)
    .catch((e) => console.error("[api] privacy job failed:", e))
    .then(() => emailOfficerAlerts(store))
    .catch((e) => console.error("[api] officer alerts failed:", e));
setTimeout(privacyJob, 60_000).unref();
const privacyTimer = setInterval(privacyJob, 3_600_000);
privacyTimer.unref();

app.listen(port, () => console.log(`[api] Wexmira on http://localhost:${port} (db: ${describeDb(db)})`));

const shutdown = () => {
  worker?.stop();
  clearInterval(privacyTimer);
  app.close(() => {
    void store.close().then(() => process.exit(0));
  });
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
