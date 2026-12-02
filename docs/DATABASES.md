# Databases

Wexmira stores everything (survey drafts and versions, responses, quotas, contacts, suppressions, mail accounts, campaigns, the email queue, the audit log) through one storage layer, `packages/db`, built on [Kysely](https://kysely.dev). SQLite stays the default: one file, no server, nothing to install.

## Supported engines

| Engine | Tested with | URL | Driver |
|---|---|---|---|
| SQLite (default) | 3.46 (`node:sqlite`, Node 22) | `sqlite:./wexmira.db` or a plain path | built into Node |
| PostgreSQL | 16.16 | `postgres://user:pass@host:5432/db` | `pg` |
| MySQL | 8.4.13 | `mysql://user:pass@host:3306/db` | `mysql2` |
| MariaDB | 11.4.14 | `mariadb://user:pass@host:3306/db` | `mysql2` |
| Microsoft SQL Server | 2022 (16.0, CU28) | `mssql://user:pass@host:1433/db?trustServerCertificate=true` (also `sqlserver://`) | `tedious` + `tarn` |
| CockroachDB | 24.3.6 | `cockroachdb://user@host:26257/db?sslmode=verify-full` | `pg` (PostgreSQL wire protocol) |

"Tested" means the whole storage suite (7 tests, every Store method) and the end-to-end MCP test (a real stdio MCP server process designing, publishing, emailing and exporting) passed against that version in Docker on 30 Nov 2026; see [the screenshot](screenshots/tests-engines.png). Older versions are not tested; the minimums the SQL needs are PostgreSQL 12, MySQL 8.0.16 (CHECK constraints), MariaDB 10.6 and SQL Server 2016 (`DROP ... IF EXISTS`, used only by the tests).

Drivers are loaded only for the engine you use: an SQLite setup never loads `pg`, `mysql2` or `tedious`, and a server setup does not need Node's `--experimental-sqlite` flag.

### Not supported

| Engine | Why |
|---|---|
| Oracle | Kysely has no built-in Oracle dialect and we have no way to test it here. |
| Amazon Aurora, Neon, Supabase, Azure Database, Google Cloud SQL, PlanetScale | Not separate engines: use the matching URL (Aurora PostgreSQL/MySQL, Neon/Supabase = PostgreSQL, PlanetScale = MySQL). Not tested by us. PlanetScale (Vitess) ignores foreign keys by default; Wexmira still works but relies on them for cascading deletes. |
| Cloudflare D1, Turso/libSQL | SQLite-compatible, but need their own Kysely dialects; not wired up yet. |
| MongoDB and other non-SQL stores | The storage layer is SQL. |

## Configuration

Set one of these (first one wins):

| Variable | Meaning |
|---|---|
| `WEXMIRA_DB_URL` | Connection URL from the table above. |
| `WEXMIRA_CONFIG` | Path to a JSON file: `{ "db": { "url": "postgres://...", "pool": 10 } }` |
| `WEXMIRA_DB` | SQLite file path (the older setting, still read). Default `./wexmira.db`. |
| `WEXMIRA_DB_POOL` | Connections per process for server engines (default 10). |

The MCP server, the API server and the email worker read the same variables, so point them all at the same database.

Check a connection (runs pending migrations, prints the engine, server version and tables):

```sh
npm run db:check                       # uses the variables above
npm run db:check -- postgres://wexmira:secret@localhost:5432/wexmira
```

## Migrations

Migrations run automatically when a process opens the database and are recorded in `schema_migrations`. They are written once with Kysely's schema builder and produce the same tables, keys, CHECK constraints and indexes on every engine. Migrations 1 and 2 also keep the exact SQLite SQL they shipped with, so SQLite databases created before multi-engine support open unchanged.

Per-engine column types: ids `text` / `varchar(191)` (MySQL) / `nvarchar(200)` (SQL Server); JSON and long text `text` / `longtext` / `nvarchar(max)`; timestamps are ISO 8601 UTC strings on every engine. MySQL and MariaDB tables use `utf8mb4` with `utf8mb4_unicode_ci`, so Sinhala, Tamil and emoji are stored correctly.

Notes:
- MySQL and MariaDB commit each DDL statement, so a migration that fails half-way there must be fixed by hand; the other engines roll the whole migration back.
- Email addresses match without case everywhere (contacts, suppressions, unsubscribes). PostgreSQL and CockroachDB get unique `lower(email)` indexes; the others use case-insensitive collations.
- The email queue is claimed with conditional `UPDATE`s, so several workers can share one PostgreSQL, MySQL or SQL Server database without sending an email twice.

## Switching engines, backups and restores

The web admin (**Admin › Database**, admin role) shows the engine in use, how it was configured (`WEXMIRA_DB_URL`, `WEXMIRA_CONFIG`, `WEXMIRA_DB` or the default file), the applied migrations and the rows per table. From there:

- **Test connection**: fill in engine, host, port, database, user, password and TLS (or a path for SQLite, or a whole URL). Wexmira connects without changing anything and reports the server version and whether the database is empty, already holds Wexmira tables (with their migrations) or holds other tables. Passwords are never sent back. Also MCP `test_database_connection` and `POST /api/admin/database/test`.
- **Copy all data to this database**: creates the Wexmira tables in the tested (empty) database, copies every row, then compares the row counts table by table. Nothing changes in the database in use. Then set `WEXMIRA_DB_URL` to the new URL (in `.env` or the service's environment), keep `WEXMIRA_SECRET` the same (mail passwords are encrypted with it) and restart; MCP clients need the same URL. Responses that arrive between the copy and the restart stay in the old database, so copy during a quiet time or close the surveys first.
- **Download backup**: one JSON file (`wexmira-backup`, format 1) with every table, readable by any engine. Mail credentials stay encrypted; sign-in sessions are left out.
- **Restore from a backup**: replaces the rows of every table with the backup's, in one transaction where the engine allows it. A safety backup of the current data is written first (to `backups/`, or `WEXMIRA_BACKUP_DIR`), and everyone has to sign in again. A backup from a newer Wexmira (more migrations) is refused.

Without the web app (server stopped):

```sh
npm run db:copy -- postgres://wexmira:secret@db.example.com:5432/wexmira   # copy ./wexmira.db (or WEXMIRA_DB_URL) into PostgreSQL
npm run db:copy -- --backup wexmira-backup.json                             # write a JSON backup
```

The copy, backup and restore code is `packages/db/src/transfer.ts`; it is covered by the storage suite (so it runs on every engine in `npm run test:engines`), by `apps/api/src/admin.test.ts` and by the browser test `apps/web/tests/admin.test.mjs`. SQLite → PostgreSQL was also checked by hand on 1 Dec 2026 (see docs/PROGRESS.md).

## Testing every engine

`docker/test-dbs.compose.yml` starts throwaway PostgreSQL, MySQL, MariaDB, SQL Server and CockroachDB containers on loopback ports (55432, 53306, 53307, 51433, 56257).

```sh
npm run test:engines                    # start, test, then remove containers and volumes
npm run test:engines -- --only postgres,mysql
npm run test:engines -- --keep          # leave the containers running
docker compose -f docker/test-dbs.compose.yml down -v --rmi all   # also delete the images
```

The images take about 4.4 GB (SQL Server alone 2.2 GB). `npm test` always runs the same storage suite on SQLite.

## Privacy notes per engine

GDPR does not prefer one engine. What matters is where the database and its backups run, who runs it (a managed database is a processor), TLS on the connection and encryption of the disk, and how long deleted rows linger in the engine's own files and logs (SQLite free pages and WAL, PostgreSQL dead tuples and WAL archives, MySQL/MariaDB binary logs, SQL Server log backups, managed snapshots). Wexmira turns on SQLite secure delete and compacts the file after erasures; for the others see the table in [GDPR.md](GDPR.md#deleted-data-inside-the-database).
