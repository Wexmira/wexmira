#!/usr/bin/env node
/**
 * Check the audit log's hash chain (GDPR accountability): every entry carries the hash of the one before, so
 * changed, inserted or deleted entries show up. Uses WEXMIRA_DB_URL / WEXMIRA_DB like the server.
 *   npm run audit:verify
 * Exit code 0 = intact, 1 = problems found.
 */
import { dbConfigFromEnv, describeDb, Store } from "@wexmira/db";

const config = dbConfigFromEnv(process.env);
const store = await Store.open(config);
try {
  const r = await store.verifyAuditChain();
  console.log(`Audit log of ${describeDb(config)}: ${r.checked} chained entries checked (ids ${r.firstId ?? "-"}..${r.lastId ?? "-"}), ${r.unchained} older entries without a chain.`);
  if (r.ok) console.log("Intact.");
  else {
    if (r.altered.length) console.log(`Changed entries (content or hash does not match): ${r.altered.join(", ")}`);
    if (r.brokenLinks.length) console.log(`Broken links (an entry before was deleted or inserted, or two servers wrote at the same moment): ${r.brokenLinks.join(", ")}`);
  }
  process.exitCode = r.ok ? 0 : 1;
} finally {
  await store.close();
}
