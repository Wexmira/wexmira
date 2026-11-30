/**
 * Database connection settings. One URL picks the engine:
 *
 *   sqlite:./wexmira.db  or a plain file path      SQLite (node:sqlite, the default)
 *   postgres://user:pass@host:5432/db               PostgreSQL
 *   cockroachdb://user@host:26257/db?sslmode=...    CockroachDB (PostgreSQL wire protocol)
 *   mysql://user:pass@host:3306/db                  MySQL 8+
 *   mariadb://user:pass@host:3306/db                MariaDB 10.6+ (same driver as MySQL)
 *   mssql://user:pass@host:1433/db                  Microsoft SQL Server 2019+ (also sqlserver://)
 *
 * Environment: WEXMIRA_DB_URL wins; else WEXMIRA_DB (an SQLite path, kept
 * for older setups); else ./wexmira.db. A JSON config file can be named in
 * WEXMIRA_CONFIG: { "db": { "url": "...", "pool": 10 } }.
 */
import { readFileSync } from "node:fs";

export type DialectName = "sqlite" | "postgres" | "mysql" | "mssql";
export type EngineName = "sqlite" | "postgres" | "cockroachdb" | "mysql" | "mariadb" | "mssql";

export interface DbConfig {
  /** SQL dialect used to build queries. */
  dialect: DialectName;
  /** The engine named in the URL (cockroachdb and mariadb share a dialect with postgres and mysql). */
  engine: EngineName;
  /** Connection URL for server engines (normalised for the driver). */
  url?: string;
  /** SQLite file path or ":memory:". */
  path?: string;
  /** Pool size for server engines (default 10). */
  pool?: number;
}

const SCHEMES: Record<string, EngineName> = {
  "sqlite:": "sqlite",
  "file:": "sqlite",
  "postgres:": "postgres",
  "postgresql:": "postgres",
  "cockroachdb:": "cockroachdb",
  "cockroach:": "cockroachdb",
  "mysql:": "mysql",
  "mariadb:": "mariadb",
  "mssql:": "mssql",
  "sqlserver:": "mssql",
};

const DIALECT: Record<EngineName, DialectName> = {
  sqlite: "sqlite",
  postgres: "postgres",
  cockroachdb: "postgres",
  mysql: "mysql",
  mariadb: "mysql",
  mssql: "mssql",
};

/** Parse a connection URL or an SQLite path. */
export function parseDbUrl(input: string, pool?: number): DbConfig {
  const s = input.trim();
  if (s === ":memory:") return { dialect: "sqlite", engine: "sqlite", path: ":memory:" };
  const m = /^([a-z][a-z0-9+.-]*:)/i.exec(s);
  // "C:\data\x.db" has a one-letter "scheme": treat it as a path.
  const engine = m && m[1]!.length > 2 ? SCHEMES[m[1]!.toLowerCase()] : undefined;
  if (m && m[1]!.length > 2 && !engine) throw new Error(`Unsupported database URL scheme '${m[1]}'. Use sqlite:, postgres:, cockroachdb:, mysql:, mariadb: or mssql:`);
  if (!engine || engine === "sqlite") {
    const path = engine ? s.replace(/^(sqlite|file):(\/\/)?/i, "") || ":memory:" : s;
    return { dialect: "sqlite", engine: "sqlite", path };
  }
  const url = engine === "cockroachdb" ? s.replace(/^cockroach(db)?:/i, "postgresql:") : engine === "mariadb" ? s.replace(/^mariadb:/i, "mysql:") : s;
  return { dialect: DIALECT[engine], engine, url, ...(pool ? { pool } : {}) };
}

/** Settings from the environment (and the optional WEXMIRA_CONFIG file). */
export function dbConfigFromEnv(env: NodeJS.ProcessEnv = process.env): DbConfig {
  let file: { db?: { url?: string; pool?: number } } = {};
  if (env.WEXMIRA_CONFIG) file = JSON.parse(readFileSync(env.WEXMIRA_CONFIG, "utf8")) as typeof file;
  const pool = env.WEXMIRA_DB_POOL ? Number(env.WEXMIRA_DB_POOL) : file.db?.pool;
  return parseDbUrl(env.WEXMIRA_DB_URL ?? file.db?.url ?? env.WEXMIRA_DB ?? "wexmira.db", pool);
}

/** The URL with its password hidden, for logs. */
export function describeDb(c: DbConfig): string {
  if (c.dialect === "sqlite") return `sqlite ${c.path}`;
  return `${c.engine} ${c.url!.replace(/\/\/([^:@/]+):[^@/]*@/, "//$1:***@")}`;
}
