import assert from "node:assert/strict";
import { test } from "node:test";
import { dbConfigFromEnv, describeDb, parseDbUrl } from "./config.js";

test("connection URLs pick the engine and dialect", () => {
  assert.deepEqual(parseDbUrl(":memory:"), { dialect: "sqlite", engine: "sqlite", path: ":memory:" });
  assert.deepEqual(parseDbUrl("data/wexmira.db"), { dialect: "sqlite", engine: "sqlite", path: "data/wexmira.db" });
  assert.deepEqual(parseDbUrl("C:\data\w.db"), { dialect: "sqlite", engine: "sqlite", path: "C:\data\w.db" });
  assert.deepEqual(parseDbUrl("sqlite:./w.db"), { dialect: "sqlite", engine: "sqlite", path: "./w.db" });
  assert.equal(parseDbUrl("postgres://u:p@h/db").dialect, "postgres");
  assert.deepEqual(parseDbUrl("cockroachdb://root@h:26257/db?sslmode=disable"), { dialect: "postgres", engine: "cockroachdb", url: "postgresql://root@h:26257/db?sslmode=disable" });
  assert.deepEqual(parseDbUrl("mariadb://u:p@h:3306/db", 4), { dialect: "mysql", engine: "mariadb", url: "mysql://u:p@h:3306/db", pool: 4 });
  assert.equal(parseDbUrl("sqlserver://sa:x@h/db").dialect, "mssql");
  assert.throws(() => parseDbUrl("oracle://h/db"), /Unsupported database URL scheme/);
});

test("environment: WEXMIRA_DB_URL wins over the older WEXMIRA_DB path", () => {
  assert.equal(dbConfigFromEnv({}).path, "wexmira.db");
  assert.equal(dbConfigFromEnv({ WEXMIRA_DB: "x.db" }).path, "x.db");
  const c = dbConfigFromEnv({ WEXMIRA_DB: "x.db", WEXMIRA_DB_URL: "mysql://u:secret@h/db", WEXMIRA_DB_POOL: "3" });
  assert.deepEqual([c.engine, c.pool], ["mysql", 3]);
  assert.equal(describeDb(c), "mysql mysql://u:***@h/db");
});
