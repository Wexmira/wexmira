# apps/web

The Wexmira web UI: React 19 + Vite, served by `apps/api` at `/` (`npm start` from the repo root builds it and starts the server on :8787).

**No survey logic of its own.** Every survey action is `POST /api/tools/<name>`, which runs the MCP server's tool handlers with the caller's role checked (see `apps/api/src/web.ts`). The preview runs the shared engine (`runnerState` in `@wexmira/schema`) in the browser. So the UI and MCP clients always behave the same.

| Page | What |
|---|---|
| Sign-in / first run | Local users (scrypt passwords, HttpOnly session cookie). The first visit creates the admin. |
| Surveys | List with status filter and search; create (title or survey JSON), duplicate, archive/unarchive, delete (admin). |
| Survey → Design | Welcome page, pages, questions, options, end pages. Click a text to edit it; add/move/duplicate/remove questions and pages; required flags; add options. |
| Survey → Logic & quotas | Routing rules in plain words (remove), display conditions, quotas with live progress (edit limit, count-only), variables, hidden fields. |
| Survey → Preview | Runs the draft page by page with the engine; hidden fields, language, live quota counts; shows the path, variables and kept answers. Nothing is stored. |
| Survey → Responses | Status chips, updated-since date, text search, paging, response detail, delete (editor), CSV / Excel / SPSS download. |
| Survey → Results | Started / complete / partial / screened out / quota full, completion rate, quota bars, a chart per question (NPS, CSAT, CES scores, matrix heat table, latest text answers). |
| Users (admin) | Add, change role, reset password, disable, delete. The last active admin can't be demoted or removed. |
| Account | Own name and password. |

Development: `npm run dev:api` (API on :8787) and `npm run dev:web` (Vite on :5173, proxies `/api`).

Tests: `npm run test:ui` (repo root) drives the installed Chrome or Edge with playwright-core against a real server on a temporary SQLite file; `npm run screenshots` does the same and writes `docs/screenshots/web-*.png`. Set `WEXMIRA_CHROME` to choose the browser.

Planned (docs/PLAN.md): the respondent runner at `/s/:id` (M2), drag-and-drop Creator with logic, quota, translation and theme editors (M3), the full Dashboard (M5).
