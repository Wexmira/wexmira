// Copy every Wexmira table from the database in use (WEXMIRA_DB_URL, WEXMIRA_DB or ./wexmira.db)
// into another, empty database, e.g. SQLite -> PostgreSQL, then compare the row counts.
// Usage: npm run db:copy -- <target URL> [--overwrite]
//        npm run db:copy -- --backup <file.json>     (write a JSON backup instead)
// Stop the server first, so no responses arrive during the copy. Keep WEXMIRA_SECRET the same.
import { writeFileSync } from "node:fs";
import { backupDatabase, copyDatabase, dbConfigFromEnv, describeDb, Secrets, Store } from "../packages/db/dist/index.js";

const args = process.argv.slice(2);
const source = dbConfigFromEnv();
const secrets = process.env.WEXMIRA_SECRET ? new Secrets(process.env.WEXMIRA_SECRET) : undefined;
if (!args.length) {
  console.error("Usage: npm run db:copy -- <target URL> [--overwrite]   or   npm run db:copy -- --backup <file.json>");
  process.exit(2);
}
const store = await Store.open(source, secrets);
try {
  if (args[0] === "--backup") {
    const file = args[1] ?? `wexmira-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const b = await backupDatabase(store);
    writeFileSync(file, JSON.stringify(b));
    console.log(`backup of ${describeDb(source)} written to ${file}`);
  } else {
    console.log(`copying ${describeDb(source)} -> ${args[0].replace(/\/\/([^:@/]+):[^@/]*@/, "//$1:***@")}`);
    const r = await copyDatabase(store, args[0], { ...(secrets ? { secrets } : {}), overwrite: args.includes("--overwrite") });
    for (const [t, n] of Object.entries(r.tables)) if (n) console.log(`  ${t.padEnd(16)} ${n}`);
    console.log(`done: row counts match. Now set WEXMIRA_DB_URL to the new URL and restart Wexmira.`);
  }
} catch (e) {
  console.error(`failed: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
} finally {
  await store.close();
}
