/**
 * Opens a Kysely instance for a DbConfig. Drivers are loaded on demand, so
 * an SQLite setup never loads pg, mysql2 or tedious (and a server setup does
 * not need the --experimental-sqlite flag on Node 22).
 */
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Kysely, MssqlDialect, MysqlDialect, PostgresDialect, SqliteDialect, type Dialect, type SqliteDatabase } from "kysely";
import type { DbConfig } from "./config.js";

/** Adapts node:sqlite's DatabaseSync to the better-sqlite3 shape Kysely expects. */
async function nodeSqlite(path: string): Promise<SqliteDatabase> {
  const { DatabaseSync } = await import("node:sqlite");
  if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  return {
    close: () => db.close(),
    prepare(sql: string) {
      // Write transactions take the lock up front, so two processes (API and MCP) do not deadlock.
      const text = /^\s*begin\s*$/i.test(sql) ? "BEGIN IMMEDIATE" : sql;
      const st = db.prepare(text);
      const reader = /^\s*(select|with|pragma|values)\b/i.test(text) || /\breturning\b/i.test(text);
      const args = (p: ReadonlyArray<unknown>) => p.map((v) => (typeof v === "boolean" ? Number(v) : v)) as (string | number | null)[];
      return {
        reader,
        all: (p) => st.all(...args(p)),
        run: (p) => st.run(...args(p)),
        iterate: (p) => st.all(...args(p))[Symbol.iterator](),
      };
    },
  };
}

function mssqlOptions(url: string) {
  const u = new URL(url);
  const q = u.searchParams;
  const flag = (k: string, d: boolean) => (q.has(k) ? q.get(k) === "true" || q.get(k) === "1" : d);
  return {
    server: u.hostname,
    authentication: { type: "default" as const, options: { userName: decodeURIComponent(u.username), password: decodeURIComponent(u.password) } },
    options: {
      port: Number(u.port || 1433),
      database: decodeURIComponent(u.pathname.replace(/^\//, "")) || "master",
      encrypt: flag("encrypt", true),
      trustServerCertificate: flag("trustServerCertificate", false),
    },
  };
}

async function dialectFor(c: DbConfig): Promise<Dialect> {
  const max = c.pool ?? 10;
  switch (c.dialect) {
    case "sqlite":
      return new SqliteDialect({ database: await nodeSqlite(c.path ?? ":memory:") });
    case "postgres": {
      const pg = (await import("pg")).default;
      // Counts and sums come back as text for int8; Store converts with Number().
      return new PostgresDialect({ pool: new pg.Pool({ connectionString: c.url, max }) });
    }
    case "mysql": {
      const { createPool } = await import("mysql2");
      return new MysqlDialect({ pool: createPool({ uri: c.url!, connectionLimit: max, charset: "utf8mb4" }) as never });
    }
    case "mssql": {
      const tedious = await import("tedious");
      const tarn = await import("tarn");
      const opts = mssqlOptions(c.url!);
      return new MssqlDialect({
        tarn: { ...tarn, options: { min: 0, max } },
        tedious: { ...tedious, connectionFactory: () => new tedious.Connection(opts) },
      });
    }
  }
}

export async function openKysely<DB>(c: DbConfig): Promise<Kysely<DB>> {
  return new Kysely<DB>({ dialect: await dialectFor(c) });
}
