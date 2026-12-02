// Runs the storage conformance suite, then the end-to-end MCP test, on
// PostgreSQL, MySQL, MariaDB, SQL Server and CockroachDB in throwaway
// containers (docker/test-dbs.compose.yml), with the GDPR privacy scenario
// (apps/web/tests/qa-gdpr-store.test.mjs) on each.
//
// Usage: npm run test:engines [-- --keep] [-- --only postgres,mysql]
//   --keep   leave the containers running afterwards (default: remove them and their volumes)
//   --only   run a subset of engines
// Needs Docker. Images are kept between runs; delete them with
//   docker compose -f docker/test-dbs.compose.yml down -v --rmi all
import { spawnSync } from "node:child_process";

const ENGINES = {
  postgres: "postgres://wexmira:wexmira-test@127.0.0.1:55432/wexmira",
  mysql: "mysql://wexmira:wexmira-test@127.0.0.1:53306/wexmira",
  mariadb: "mariadb://wexmira:wexmira-test@127.0.0.1:53307/wexmira",
  mssql: "mssql://sa:Wexmira-Test-2026!@127.0.0.1:51433/wexmira?trustServerCertificate=true",
  cockroachdb: "cockroachdb://root@127.0.0.1:56257/wexmira?sslmode=disable",
};

const args = process.argv.slice(2);
const keep = args.includes("--keep");
const onlyAt = args.indexOf("--only");
const names = onlyAt >= 0 ? args[onlyAt + 1].split(",") : Object.keys(ENGINES);
for (const n of names) if (!ENGINES[n]) throw new Error(`Unknown engine '${n}'. Choose from ${Object.keys(ENGINES).join(", ")}`);

const compose = ["compose", "-f", "docker/test-dbs.compose.yml"];
const run = (cmd, argv, env) => spawnSync(cmd, argv, { stdio: "inherit", env: { ...process.env, ...env }, shell: false }).status ?? 1;

if (run("docker", ["info", "--format", "{{.ServerVersion}}"]) !== 0) {
  console.error("Docker is not running. Start Docker Desktop (or the Docker service) and try again.");
  process.exit(1);
}
let status = run("docker", [...compose, "up", "-d", "--wait", ...names]);
if (status === 0) {
  const urls = names.map((n) => `${n}=${ENGINES[n]}`).join(" ");
  status = run(process.execPath, ["--no-warnings", "--test", "--test-concurrency=1", "packages/db/dist/engines.test.js"], { WEXMIRA_TEST_DB_URLS: urls });
  // GDPR store paths (finder, restriction, erasure with and without a contact, retention, ledger replay) per engine.
  console.log("\n# GDPR privacy scenario");
  const gdpr = run(process.execPath, ["--experimental-sqlite", "--no-warnings", "--test", "--test-concurrency=1", "apps/web/tests/qa-gdpr-store.test.mjs"], { WEXMIRA_TEST_DB_URLS: urls });
  status ||= gdpr;
  // The end-to-end MCP test (real stdio server process) once per engine.
  for (const n of names) {
    console.log(`\n# MCP end-to-end on ${n}`);
    const e2e = run(process.execPath, ["--experimental-sqlite", "--no-warnings", "--test", "packages/mcp/dist/mcp.test.js"], { WEXMIRA_TEST_MCP_DB_URL: ENGINES[n] });
    status ||= e2e;
  }
}
if (!keep) run("docker", [...compose, "down", "-v", "--remove-orphans"]);
process.exit(status);
