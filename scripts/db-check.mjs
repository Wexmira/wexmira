// Connection check: opens the database from WEXMIRA_DB_URL (or WEXMIRA_DB,
// or ./wexmira.db), runs any pending migrations and prints the engine, the
// server version and the tables. Usage: npm run db:check [-- <url>]
import { dbConfigFromEnv, describeDb, parseDbUrl, Store } from "../packages/db/dist/index.js";

const config = process.argv[2] ? parseDbUrl(process.argv[2]) : dbConfigFromEnv();
const started = Date.now();
try {
  const store = await Store.open(config);
  const { version } = await store.ping();
  const tables = (await store.db.introspection.getTables()).map((t) => t.name).sort();
  console.log(`database   ${describeDb(config)}`);
  console.log(`dialect    ${config.dialect}`);
  console.log(`server     ${version}`);
  console.log(`migrations ${(await store.migrations()).join(", ")}`);
  console.log(`tables     ${tables.length}: ${tables.join(", ")}`);
  console.log(`ok in ${Date.now() - started} ms`);
  await store.close();
} catch (e) {
  console.error(`Cannot use ${describeDb(config)}: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
