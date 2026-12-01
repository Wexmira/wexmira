# Connecting an MCP client

Build first: `npm install && npm run build`. Replace `/path/to/wexmira` with the absolute path of your clone. Use the same database file (`wexmira.db` in the clone is what `npm start` uses) and the same `WEXMIRA_SECRET` as the web UI.
The server needs `--experimental-sqlite` on Node 22 (harmless on newer Node).

Environment variables:

| Variable | Meaning |
|---|---|
| `WEXMIRA_DB` | SQLite file shared with the API server (default `./wexmira.db` in the current folder, so give an absolute path) |
| `WEXMIRA_DB_URL` | Use a database server instead: `postgres://`, `mysql://`, `mariadb://`, `mssql://` or `cockroachdb://` URL ([docs/DATABASES.md](../../docs/DATABASES.md)) |
| `WEXMIRA_SECRET` | 16+ character key that encrypts mail passwords. Keep it secret and keep it the same |
| `WEXMIRA_BASE_URL` | Public URL of the API server, used in survey and unsubscribe links |
| `WEXMIRA_EXPORT_DIR` | Where `export_responses` writes files |

## Claude Code

```sh
claude mcp add wexmira -s user \
  -e WEXMIRA_DB=/path/to/wexmira/wexmira.db \
  -e WEXMIRA_SECRET=change-me-to-a-long-random-string \
  -e WEXMIRA_BASE_URL=http://localhost:8787 \
  -- node --experimental-sqlite --no-warnings /path/to/wexmira/packages/mcp/dist/index.js
```

Or put `claude-code.mcp.json` in a project as `.mcp.json`.

## Google Antigravity

Agent panel → "…" → MCP Servers → Manage MCP Servers → View raw config, and merge `antigravity.mcp_config.json`.

## OpenAI Codex CLI

Append `codex.config.toml` to `~/.codex/config.toml`, or run:

```sh
codex mcp add wexmira --env WEXMIRA_DB=/path/to/wexmira/wexmira.db -- node --experimental-sqlite --no-warnings /path/to/wexmira/packages/mcp/dist/index.js
```

## Try it

Ask the agent: *"Create a CX survey with an NPS question; send detractors (0–6) to a page asking what went wrong, promoters to a page asking what they like; add a screener with a quota of 200 buyers checked after the screener; simulate a detractor and a promoter; then publish it."*
