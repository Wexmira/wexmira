// npm run screenshots: runs the UI tests (main, collect, admin, versions, look) and saves a screenshot of each page to docs/screenshots (web-*.png).
import { fileURLToPath } from "node:url";

process.env.WEXMIRA_SHOTS = fileURLToPath(new URL("../../../docs/screenshots/", import.meta.url));
await import("./ui.test.mjs");
await import("./collect.test.mjs");
await import("./admin.test.mjs");
await import("./versions.test.mjs");
await import("./look.test.mjs");
