/**
 * Runs the storage conformance suite on server engines named in
 * WEXMIRA_TEST_DB_URLS ("name=url" pairs separated by spaces), e.g. from
 * `npm run test:engines`, which starts docker/test-dbs.compose.yml.
 * Without the variable this file only reports that it was skipped.
 */
import { test } from "node:test";
import { Store } from "./index.js";
import { dropAll, ensureDatabase, freshServerStore, storeSuite, testSecrets } from "./testing.js";

const pairs = (process.env.WEXMIRA_TEST_DB_URLS ?? "")
  .split(/\s+/)
  .filter(Boolean)
  .map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)] as const);

if (!pairs.length) test("server engines (set WEXMIRA_TEST_DB_URLS to run)", { skip: true }, () => {});

for (const [name, url] of pairs) {
  let ready = false;
  const prepare = async () => {
    if (ready) return;
    await ensureDatabase(url);
    await dropAll(url);
    ready = true;
  };
  storeSuite(
    name,
    async () => {
      await prepare();
      return freshServerStore(url);
    },
    () => Store.open(url, testSecrets),
  );
}
