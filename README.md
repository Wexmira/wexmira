# Wexmira

Free, open-source survey builder that coding agents can drive. Design surveys (pages, welcome and end pages, quota-full pages, 25 question and block types incl. panels and repeating dynamic panels), add skip logic, branching and quotas, send invitations through **your own** mail server (Gmail or any SMTP), collect answers and export them to **CSV, Excel and SPSS .sav**. Everything works through **MCP**, from Claude Code, Google Antigravity, OpenAI Codex CLI or any MCP client.

> Status: **M1 done** (30 Nov 2026): the survey format and engine are complete (expressions, calculated values, conditional required/enabled, carry-forward, randomisation, quiz, timers, SurveyJS import). Storage, email queue, exports, the MCP server and the API work and are tested; the web runner (M2), Creator and Dashboard come next. See [docs/PLAN.md](docs/PLAN.md) and [docs/PROGRESS.md](docs/PROGRESS.md).

## Quick start

```sh
npm install
npm test                 # builds and runs all tests (incl. a real stdio MCP session)
npm run mcp              # MCP server on stdio
npm run dev:api          # HTTP API on :8787 (+ email worker when WEXMIRA_SECRET is set)
```

Requires Node 22.5+. Connect your agent: [examples/mcp](examples/mcp/README.md).

## Layout

| Path | What it is |
|---|---|
| `packages/schema` | Survey format v1 (Zod → `survey.schema.json`), validator, engine (branching, piping, quotas, expressions, quiz, timers), edit operations, SurveyJS importer, example `examples/cx-nps.json` |
| `packages/db` | SQLite store (drafts + versions, responses, quotas, contacts, suppressions, mail accounts, campaigns, email queue, audit log) |
| `packages/mail` | Provider presets, invitation templates, queue worker with rate limits, retries and RFC 8058 one-click unsubscribe |
| `packages/exports` | One codebook → CSV, XLSX, SPSS .sav |
| `packages/mcp` | MCP server, 58 tools ([docs/MCP-TOOLS.md](docs/MCP-TOOLS.md)) |
| `apps/api` | HTTP API: public survey + responses, unsubscribe pages, admin exports |
| `apps/web` | Runner, Creator, Dashboard (planned) |

## Scripts

`npm run build` · `npm test` · `npm run validate -- file.json` · `npm run schema:json` · `npm run docs:tools` · `npm run sample:exports`

## Licence

Apache-2.0. Our own implementation; see [docs/CLEAN-ROOM.md](docs/CLEAN-ROOM.md).
