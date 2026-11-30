/**
 * Start the API and the email worker.
 * Env: PORT (8787), WEXMIRA_DB, WEXMIRA_SECRET, WEXMIRA_API_KEY, WEXMIRA_BASE_URL.
 */
import { Secrets, Store } from "@wexmira/db";
import { MailWorker } from "@wexmira/mail";
import { createApp } from "./app.js";

const env = process.env;
const port = Number(env.PORT ?? 8787);
const store = new Store(env.WEXMIRA_DB ?? "wexmira.db", env.WEXMIRA_SECRET ? new Secrets(env.WEXMIRA_SECRET) : undefined);
const app = createApp({ store, ...(env.WEXMIRA_API_KEY ? { apiKey: env.WEXMIRA_API_KEY } : {}) });

let worker: MailWorker | null = null;
if (env.WEXMIRA_SECRET) {
  worker = new MailWorker(store, { baseUrl: env.WEXMIRA_BASE_URL ?? `http://localhost:${port}` });
  worker.start();
} else {
  console.warn("[api] WEXMIRA_SECRET not set: mail accounts and the email worker are disabled");
}

app.listen(port, () => console.log(`[api] listening on http://localhost:${port}`));

const shutdown = () => {
  worker?.stop();
  app.close(() => {
    store.close();
    process.exit(0);
  });
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
