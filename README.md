# Wexmira

Free, open-source survey builder that coding agents can drive. Design surveys (pages, welcome and end pages, quota-full pages, 25 question and block types incl. panels and repeating dynamic panels), add skip logic, branching and quotas, send invitations through **your own** mail server (Gmail or any SMTP), collect answers and export them to **CSV, Excel and SPSS .sav**. Data lives in **SQLite** (default, one file) or **PostgreSQL, MySQL, MariaDB, SQL Server or CockroachDB**. Everything works through **MCP**, from Claude Code, Google Antigravity, OpenAI Codex CLI or any MCP client.

> Status: **M1 done** (30 Nov 2026): the survey format and engine are complete (expressions, calculated values, conditional required/enabled, carry-forward, randomisation, quiz, timers, SurveyJS import). Storage (6 database engines), email queue, exports, the MCP server and the API work and are tested; the web runner (M2), Creator and Dashboard come next. See [docs/PLAN.md](docs/PLAN.md) and [docs/PROGRESS.md](docs/PROGRESS.md).

## Quick start

```sh
npm install
npm test                 # builds and runs all tests (incl. a real stdio MCP session)
npm run mcp              # MCP server on stdio
npm run dev:api          # HTTP API on :8787 (+ email worker when WEXMIRA_SECRET is set)
```

Requires Node 22.5+. Connect your agent: [examples/mcp](examples/mcp/README.md).

## Databases

| Engine | Tested version | `WEXMIRA_DB_URL` |
|---|---|---|
| SQLite (default) | 3.46 | `sqlite:./wexmira.db` (or set `WEXMIRA_DB` to a file path) |
| PostgreSQL | 16 | `postgres://user:pass@host:5432/wexmira` |
| MySQL | 8.4 | `mysql://user:pass@host:3306/wexmira` |
| MariaDB | 11.4 | `mariadb://user:pass@host:3306/wexmira` |
| SQL Server | 2022 | `mssql://user:pass@host:1433/wexmira?trustServerCertificate=true` |
| CockroachDB | 24.3 | `cockroachdb://user@host:26257/wexmira` |

Tables are created and migrated automatically. `npm run db:check` tests a connection; `npm run test:engines` runs the storage and MCP tests on every engine in throwaway Docker containers. Not supported: Oracle, MongoDB, D1/libSQL (yet). Details: [docs/DATABASES.md](docs/DATABASES.md).

## Screenshots

There is no web UI yet (the runner, Creator and Dashboard are M2+), so these show what exists today: the MCP server, the API and the tests. All are real captures from 30 Nov 2026.

| | |
|---|---|
| ![MCP session](docs/screenshots/mcp-session.png) An MCP client designs a survey, adds a branching rule, simulates a path and publishes it; the server stores it in PostgreSQL. | ![Tests on every engine](docs/screenshots/tests-engines.png) Storage suite and end-to-end MCP test on PostgreSQL, MySQL, MariaDB, SQL Server and CockroachDB. |
| ![Connection check](docs/screenshots/db-check.png) `db-check` on all six engines. | ![npm test](docs/screenshots/tests-sqlite.png) `npm test` on SQLite: 58 passing, 1 skipped (the server-engine suite, which needs Docker). |
| ![Survey definition](docs/screenshots/survey-definition.png) A survey definition: welcome page, screener with screen-out, NPS branching, quota and endings. | ![Unsubscribe page](docs/screenshots/api-unsubscribe.png) The API's one-click unsubscribe page (from an invitation token). ![Public survey JSON](docs/screenshots/api-public-survey.png) The public survey endpoint the runner will use. |

The terminal pictures are the commands' real output, rendered unchanged into a terminal frame (long runs are cut where marked).

## Layout

| Path | What it is |
|---|---|
| `packages/schema` | Survey format v1 (Zod → `survey.schema.json`), validator, engine (branching, piping, quotas, expressions, quiz, timers), edit operations, SurveyJS importer, example `examples/cx-nps.json` |
| `packages/db` | Store on Kysely for SQLite, PostgreSQL, MySQL, MariaDB, SQL Server, CockroachDB (drafts + versions, responses, quotas, contacts, suppressions, mail accounts, campaigns, email queue, audit log) |
| `packages/mail` | Provider presets, invitation templates, queue worker with rate limits, retries and RFC 8058 one-click unsubscribe |
| `packages/exports` | One codebook → CSV, XLSX, SPSS .sav |
| `packages/mcp` | MCP server, 58 tools ([docs/MCP-TOOLS.md](docs/MCP-TOOLS.md)) |
| `apps/api` | HTTP API: public survey + responses, unsubscribe pages, admin exports |
| `apps/web` | Runner, Creator, Dashboard (planned) |
| `docker/test-dbs.compose.yml` | Throwaway database servers for `npm run test:engines` |

## Scripts

`npm run build` · `npm test` · `npm run test:engines` · `npm run db:check` · `npm run validate -- file.json` · `npm run schema:json` · `npm run docs:tools` · `npm run sample:exports`

## Licence

Apache-2.0. Our own implementation; see [docs/CLEAN-ROOM.md](docs/CLEAN-ROOM.md).
