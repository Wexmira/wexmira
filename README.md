# Wexmira

Free, open-source survey builder that coding agents can drive. Design surveys (pages, welcome and end pages, quota-full pages, 25 question and block types incl. panels and repeating dynamic panels), add skip logic, branching and quotas, send invitations through **your own** mail server (Gmail or any SMTP), collect answers and export them to **CSV, Excel and SPSS .sav**. Data lives in **SQLite** (default, one file) or **PostgreSQL, MySQL, MariaDB, SQL Server or CockroachDB**. Everything works through **MCP**, from Claude Code, Google Antigravity, OpenAI Codex CLI or any MCP client, and through a **web UI** that calls the very same operations.

> Status (1 Dec 2026): **M1 done** (survey format and engine complete) and the **first web UI** is in: sign-in with local users and roles, user management, surveys list, survey design with simple editing, logic and quota views, a preview that runs the survey with the engine, responses and results. Storage (6 database engines), email queue, exports, the MCP server and the API work and are tested; the respondent runner (M2) and the full Creator and Dashboard come next. See [docs/PLAN.md](docs/PLAN.md) and [docs/PROGRESS.md](docs/PROGRESS.md).

## Quick start

```sh
npm install
npm start                # builds everything and starts the web UI + API on http://localhost:8787
npm test                 # builds and runs all tests (incl. a real stdio MCP session)
npm run test:ui          # browser tests of the web UI (uses your installed Chrome or Edge)
npm run mcp              # MCP server on stdio
```

Requires Node 22.5+. Open http://localhost:8787: the first visit creates the **admin** account, who can then add people under **Users** with one of three roles:

| Role | Can |
|---|---|
| viewer | see surveys, logic, quotas, preview, responses, results; download exports |
| editor | everything a viewer can, plus design, publish, open/close, archive, duplicate, delete responses, email campaigns |
| admin | everything, plus users, mail accounts and deleting surveys |

The UI has no survey logic of its own: every action is a call to `/api/tools/<name>`, which runs the **MCP server's tool handlers** (same input checks, same edit operations, same results), and the preview runs the shared engine in the browser. So anything done in the UI can be done by an agent over MCP and the other way round; both use revision checks, so an agent's edit and a UI edit never overwrite each other silently. Settings: `PORT`, `WEXMIRA_DB_URL` (default SQLite file `./wexmira.db`), `WEXMIRA_BASE_URL`, `WEXMIRA_SECRET` (mail), `WEXMIRA_API_KEY` (scripts). For UI development: `npm run dev:api` and `npm run dev:web` (Vite on :5173).

Connect your agent: [examples/mcp](examples/mcp/README.md).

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

### Web UI (1 Dec 2026)

Real captures, made by the browser test (`npm run screenshots`) on a fresh SQLite database with the example CX survey and 40 test respondents.

| | |
|---|---|
| ![First run](docs/screenshots/web-1-setup.png) First run: create the admin account. | ![Surveys](docs/screenshots/web-2-surveys.png) Surveys: filter by status, search, duplicate, archive, delete. |
| ![Design](docs/screenshots/web-3-design.png) Design: welcome page, pages, questions and options; click any text to edit it. | ![Logic and quotas](docs/screenshots/web-4-logic.png) Logic & quotas: routing rules in plain words, display conditions, quota progress (limits editable). |
| ![Preview](docs/screenshots/web-5-preview.png) Preview: the survey runs with the engine (branching, required answers, quotas, endings), with the path, variables and kept answers beside it. | ![Responses](docs/screenshots/web-6-responses.png) Responses: status, date and text filters, paging, one response in detail, CSV / Excel / SPSS export. |
| ![Results](docs/screenshots/web-7-results.png) Results: counts, completion rate, quotas, a chart per question, NPS. | ![Users](docs/screenshots/web-8-users.png) Users: add people, change roles, reset passwords, disable or delete. |

### MCP server, API and tests (30 Nov 2026)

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
| `packages/mcp` | MCP server, 83 tools ([docs/MCP-TOOLS.md](docs/MCP-TOOLS.md)) |
| `apps/api` | HTTP API: public survey + responses, unsubscribe pages, exports, sign-in and users, `/api/tools/<name>` (the MCP tool handlers), serves the web app |
| `apps/web` | Web UI (React 19 + Vite): surveys, design, logic and quotas, preview, responses, results, users; browser tests in `apps/web/tests` |
| `docker/test-dbs.compose.yml` | Throwaway database servers for `npm run test:engines` |

## Scripts

`npm start` · `npm run build` · `npm run build:web` · `npm test` · `npm run test:ui` · `npm run screenshots` · `npm run dev:web` · `npm run test:engines` · `npm run db:check` · `npm run validate -- file.json` · `npm run schema:json` · `npm run docs:tools` · `npm run sample:exports`

## Licence

Apache-2.0. Our own implementation; see [docs/CLEAN-ROOM.md](docs/CLEAN-ROOM.md).
