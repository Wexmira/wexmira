import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { Store } from "./index.js";
import { storeSuite, testSecrets } from "./testing.js";

// In-memory SQLite for each test; a temp file to check reopening.
const dir = mkdtempSync(join(tmpdir(), "wexmira-db-"));
const file = join(dir, "reopen.db");
after(() => rmSync(dir, { recursive: true, force: true }));

let first = true;
storeSuite(
  "SQLite",
  async () => {
    if (!first) return Store.open(":memory:", testSecrets);
    first = false;
    return Store.open(file, testSecrets);
  },
  () => Store.open(`sqlite:${file}`, testSecrets),
);
