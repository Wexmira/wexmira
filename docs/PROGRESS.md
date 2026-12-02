# Wexmira: progress

Short log of what is built, how it was checked and what comes next. The plan is in [PLAN.md](PLAN.md).

## 30 Nov 2026: M1 done (survey format and engine complete)

M0 (the scaffold: format, engine, ops, SQLite store, email queue, exports, MCP server, API) was already in place. M1 adds everything the SurveyJS Form Library can express, as our own format and code.

**Built (each step its own commit on `main`):**

| Area | What |
|---|---|
| Expressions | Own parser and evaluator (`packages/schema/src/expression.ts`, no `eval`): arithmetic, comparisons, and/or/not, lists, `{q.id}` / `{var.id}` / `{hidden.id}` / `{quiz.score}` references with dot paths, 32 functions (`iif`, `sum`, `avg`, `count`, `contains`, `containsAny`, `age`, `dateDiff`, `pluck`...). Used in `{expr}` conditions, calculated variables, `setVariable` expr, question `validators` and `expression` questions. |
| Server-side safety | The engine now takes answers page by page: answers to skipped pages, hidden questions or read-only questions never count for logic, quotas or calculations, and the store saves only what the engine accepted. |
| Conditional questions | `requiredIf`, `enableIf` (read-only keeps `defaultValue`), `defaultValue`, option `showIf` / `enableIf`, carry-forward `optionsFrom` (selected / unselected / all), `selectAll`, comment boxes (`allowComment`), `setAnswer` rule action (copy or set a later answer). |
| Question types | 25 types and blocks: new `tagbox`, `image_picker`, `image`, `multiple_text`, `slider` (incl. range), `signature`, `expression`, `matrix_dropdown`, `matrix_dynamic`, `panel`, `dynamic_panel` (repeating entries with per-entry logic). |
| Random order | Seeded shuffles: options (with `fixed` anchors), matrix rows, questions on a page, groups of neighbouring pages (`randomGroup`). The runner sends its seed; the server replays the same page order. |
| Quiz and timers | `correctAnswer` + `points`, score / percent / pass mark, `{quiz.score}` in logic and texts; time limits per page and per survey (timed-out pages skip required checks; survey time-out completes). |
| SurveyJS import | `importSurveyJs()` / MCP `import_surveyjs_json`: reads SurveyJS JSON files (public format, clean-room) incl. their expression syntax; lists everything it could not map. |
| Edit operations | Questions inside panels and templates, `duplicatePage` / `duplicateQuestion` (fresh ids, internal references follow), translations by key (`getTranslations` / `setTranslations`), `renameId` also rewrites expressions. |
| Storage | Migration 2: `comments_json`, `meta_json` (quiz score, seed, timings, time-out). |
| Exports | Columns for every new type (CSV / XLSX / SAV from one codebook): dynamic panels as `<id>_count` + one block per entry slot, matrix cells, slider low/high, signed 1/0, quiz score columns. |
| MCP | 58 tools (was 52). New: `import_surveyjs_json`, `duplicate_page`, `duplicate_question`, `set_randomization`, `get_translations`, `set_translation`; `add_question` / `move_question` accept panel ids; `update_page` sets random order and time limits; `get_survey_format` part `expressions`; `simulate_response` takes `seed` and `timings`. |

**Checked:**
- `npm test`: **51 tests, all passing** (was 17), incl. a real stdio MCP session that imports a SurveyJS file, builds panels and expressions, randomises, translates and simulates.
- A `.sav` with all new column kinds (Sinhala labels, value labels, missing values) read back correctly with pyreadstat 1.3.8.
- `docs/MCP-TOOLS.md` and `packages/schema/survey.schema.json` regenerated from code.

**Known limits (by design for now):** panels don't nest; `allowOther` / `allowComment` aren't allowed inside dynamic panel templates; matrix columns have no conditions; time limits trust the timings the runner sends; choices from a REST URL and input masks are M2.

## 30 Nov 2026: more database engines, screenshots

Dinuka asked for PostgreSQL, MySQL and other engines besides SQLite, tested in temporary containers that are deleted afterwards, and for screenshots.

**Built (commits on `main`):**

| Area | What |
|---|---|
| Storage layer | `packages/db` rewritten on Kysely: SQLite (`node:sqlite`, default), PostgreSQL, CockroachDB, MySQL, MariaDB, SQL Server. `WEXMIRA_DB_URL` (or `WEXMIRA_CONFIG` JSON, or the old `WEXMIRA_DB` SQLite path) picks the engine; drivers load on demand. The Store API is now async (`await Store.open(url)`); MCP tools, API, mail worker and tests were updated. |
| Migrations | Written once with the schema builder for every engine; SQLite keeps its shipped SQL byte for byte (checked with a diff), so old SQLite files open unchanged. |
| Portability | Per-dialect upserts for quota counts, case-insensitive email matching (lower() indexes on PostgreSQL), OFFSET/FETCH paging on SQL Server, utf8mb4 tables on MySQL/MariaDB, queue claims by conditional UPDATE (safe with several workers), strictly increasing timestamps so ordering is the same on every engine. Revision-checked draft saves are now atomic. |
| Tests | One conformance suite (`packages/db/src/testing.ts`, 7 tests covering every Store method) runs on SQLite in `npm test` and on each server engine in `npm run test:engines`; the end-to-end MCP test can target a server (`WEXMIRA_TEST_MCP_DB_URL`). `config.test.ts` covers URL parsing. |
| Tools | `docker/test-dbs.compose.yml`, `npm run test:engines` (`--keep`, `--only`), `npm run db:check`. |
| Docs | [DATABASES.md](DATABASES.md) (supported and unsupported engines, settings, migrations), README databases and screenshots sections, 7 screenshots in `docs/screenshots`. |

**Checked:**
- `npm test`: 59 tests, 58 pass, 1 skipped (the server-engine suite when `WEXMIRA_TEST_DB_URLS` is unset).
- `npm run test:engines` (run twice): storage suite 35/35 (7 per engine) and end-to-end MCP test 5/5 on each of PostgreSQL 16.16, MySQL 8.4.13, MariaDB 11.4.14, SQL Server 2022 CU28 and CockroachDB 24.3.6.
- `db:check` connected to all six engines; a wrong password gives a clear error.
- Afterwards the test containers, their volumes and network, and the four images pulled for the test (MySQL, MariaDB, SQL Server, CockroachDB, 4.4 GB) were removed; `postgres:16` was already on the PC and was kept. Docker's image list and `docker system df` match the state before the test.

**Known limits:** Oracle, D1/libSQL and non-SQL stores are not supported; MySQL/MariaDB cannot roll back a half-applied migration (DDL auto-commits); older server versions are untested.

**QA chunk 10 (databases):** run `npm run test:engines`; point the MCP server at PostgreSQL and MySQL (`WEXMIRA_DB_URL`) and repeat chunk 9 there; check Sinhala/Tamil text, email case rules and exports from each engine; try two API processes sending from one queue.

## 1 Dec 2026: first web UI (sign-in, users, surveys, design, preview, responses, results)

Dinuka asked (WhatsApp, 1 Dec) for a web UI to see and manage surveys, users, responses and so on, not only MCP. This is the first working UI milestone, pulled forward from M3/M5/M7; the full drag-and-drop Creator and Dashboard stay in those milestones.

**Design rule kept: no duplicate logic.** The UI calls `POST /api/tools/<name>`, which runs the MCP server's own tool handlers (same Zod input checks, same `ops.ts` edits, same revision checks, same results). The preview runs the shared engine in the browser. The audit log records `web:<email>` for UI actions and `mcp` for agents.

**Built (commits on `main`):**

| Area | What |
|---|---|
| Storage | Migration 3: `users` (email stored lower-case, role admin/editor/viewer, scrypt password hash, disabled) and `sessions` (only a SHA-256 of the token is stored, 7-day expiry). Store: users CRUD with a last-active-admin guard, `verifyLogin` (constant work for unknown emails), sessions (a password change or disabling signs the user out everywhere), `duplicateSurvey`, `deleteSurvey` (versions, responses, quota counts, campaigns and their queue), `listSurveys({ includeArchived })`. Covered by the conformance suite on every engine. |
| Engine | `runnerState(survey, input, submittedPages)`: where a page-by-page runner stands (same routing, display conditions, required checks, quotas and endings as `run()`), used by the preview and later by the M2 runner. `displayAnswer` now shows yes/no labels, matrix rows ("Ease of use: Satisfied; ...") and multiple-text items. |
| Results | `summarize()` in `@wexmira/exports`: per question counts per option, scale distribution and mean, NPS (promoters/passives/detractors), CSAT top-two-box %, CES mean, matrix row x column counts, latest text answers. |
| MCP | 61 tools (was 58): `duplicate_survey`, `delete_survey` (needs `confirm: true`), `response_stats`; `list_surveys` takes `includeArchived`; `set_survey_status` can return a never-published archived survey to `draft`. |
| API | `apps/api/src/web.ts`: `/api/auth/state|setup|login|logout`, `/api/me`, `/api/users` (admin), `/api/tools` and `/api/tools/:name` with role checks (viewer = read-only tools; editor = design, publish, responses, campaigns; admin = also `delete_survey`, mail accounts, `suppress_email`, `process_email_queue`; `export_responses` writes server files so it is MCP-only, the UI downloads from `/api/surveys/:id/export`). HttpOnly SameSite=Strict cookie (Secure on https), JSON-only + same-origin check on cookie writes, 10 failed sign-ins per 15 min per address. The old admin routes accept the API key or a session. The server serves `apps/web/dist` with client-side routes and a CSP. |
| Web | `apps/web` (React 19, React Router 7, Vite 7; no chart library: own SVG/CSS bars). Pages: first-run admin setup, sign-in, Surveys (filters, search, create from title or JSON, duplicate, archive/unarchive, delete), survey Design (welcome page, pages, questions, options, end pages; click-to-edit titles, texts and option labels; add/move/duplicate/remove questions and pages; required flags; add/remove options; add end pages), Logic & quotas (rules in plain words, display conditions, quotas with progress, editable limit, count-only switch, variables, hidden fields), Preview (engine run with hidden fields, language, live quota counts; path, variables and kept answers), Responses (status chips, updated-since, search, paging, detail drawer, delete, CSV/Excel/SPSS), Results (KPIs, completion rate, quota bars, chart per question), Users (add, role, reset password, disable, delete), Account (name, password). |
| Run | `npm start` = build everything and start on http://localhost:8787 (SQLite `./wexmira.db` by default). `npm run dev:web` for Vite. |
| Tests | `apps/api/src/web.test.ts` (6: setup, users and roles, tool endpoint and audit actor, CSRF, sessions, static files), store suite +2 (users/sessions, duplicate/delete), `runner.test.ts` (3), `stats.test.ts` (1), MCP e2e +1. Browser tests `apps/web/tests/ui.test.mjs` (7, playwright-core driving the installed Chrome against the real server on a temp SQLite file): setup, surveys list, editing incl. a conflicting MCP edit, logic/quotas, preview branching and screen-out, publish + 40 responses + filters + results, users and the viewer role. |
| Docs | README (run, roles, 8 new screenshots `docs/screenshots/web-*.png` from `npm run screenshots`), `apps/web/README.md`, `docs/MCP-TOOLS.md` regenerated. |

**Checked:**
- `npm test`: 72 of my tests pass + 1 skipped (server-engine suite without Docker). The run also picks up the QA agent's uncommitted `packages/mcp/src/qa-flow.test.ts` (7 tests incl. one `# TODO` known bug: spreadsheet formula injection in CSV/XLSX exports), so the full count on this PC was 79: 77 pass, 1 skipped, 1 todo, 0 failed.
- `npm run test:ui`: 7/7 in headless Chrome, three runs in a row.
- `npm run test:engines -- --only postgres,mysql`: storage suite 18/18 (9 per engine, incl. users and sessions) and the MCP end-to-end test 6/6 on PostgreSQL 16 and MySQL 8.4. Afterwards the containers, volumes and network were gone and the `mysql:8.4` image pulled for the run was deleted (`postgres:16` was already on the PC and kept). MariaDB, SQL Server and CockroachDB were not re-run this time (no schema-builder features beyond what they passed on 30 Nov).

**Known limits:** no adding/editing of routing rules, conditions or quotas beyond limit/active in the UI yet (MCP can; the logic editors are M3); the preview can't fill signature, file upload, matrix dropdown/dynamic and dynamic panel questions; no password-reset email (an admin resets passwords); one language edited at a time (the survey's default); the respondent page `/s/:id` is still the M2 placeholder; sessions live in the database, sign-in rate limits in memory.

**QA chunk 11 (web UI):** `npm start`, open http://localhost:8787. Check: first-run setup only once; sign-in errors and the 10-tries limit; each role's buttons and that the API refuses what a role can't do (`POST /api/tools/<name>` with the cookie); surveys list filters, duplicate, archive/unarchive, delete; editing titles, options, required, add/move/duplicate/remove questions and pages, end pages, welcome page; conflicting edits (edit the same survey over MCP while the page is open); logic and quota views against `list_logic` / `list_quotas`; preview paths against `simulate_response` for the same answers (incl. quotas full, hidden fields, piping, random order, Sinhala/Tamil text); publish/open/close; responses filters, paging, detail, delete, the three downloads; results numbers against `response_summary` / `response_stats`; users page (last-admin guard, disable, reset, delete); account page; repeat a short pass with `WEXMIRA_DB_URL` on PostgreSQL. Also try narrow (phone) widths.

## 1 Dec 2026: fixes from QA task 64f662 (M1 MCP run)

| Bug (QA severity) | Fix |
| --- | --- |
| CSV/XLSX formula injection (major, security) | `safeText` in `@wexmira/exports`: text starting with `=` `+` `-` `@`, tab, CR or their full-width forms gets a leading `'` in answers, value labels, CSV header labels and the XLSX label sheets. Numbers are untouched. |
| `.sav` cut text at 255 bytes (minor-major) | Very long strings (record 7.14, 255-byte segments) up to SPSS's 32767 bytes; checked with pyreadstat 1.3.8. |
| `today()` / `age()` used the UTC date (minor) | New `settings.timeZone` (IANA, validated); default is the server's zone, not UTC. |
| `round(1.005, 2)` gave 1 (minor) | Rounds the decimal digits as written, halves away from zero. |
| Duplicate logic rule ids accepted (minor) | `add_logic_rule` refuses an id that is already used. |
| Missing fields exported as `undefined` (trivial) | Empty cells. |

QA's `packages/mcp/src/qa-flow.test.ts` is now committed and its formula-injection `todo` is a real test. `npm test`: 85 tests, 84 pass, 1 skipped (server engines without Docker), 0 todo, 0 failed.

## 1 Dec 2026: fixes from the QA web UI run (qa/out/web-ui-bugs.md)

| Bug | Fix |
| --- | --- |
| Session expiry not handled in the UI (major) | Any 401 outside `/api/auth/*` drops the user: sign-in page with "Your session has ended", same URL afterwards. |
| Malformed `%` in the cookie: 500 | The cookie is ignored (not signed in). |
| Malformed `%` in a URL path: 500 | 400. |
| `Origin: null`: 500 | 403. |
| Connection hangs after a 413 | The body is read to the end (up to 20 MB, then the connection is closed). |
| `disabled: "false"` disabled the user; fields coerced with `String()` | User fields must have the right JSON type (400 otherwise). |
| No length limits | Email 254, name 200, password 256 characters; survey titles 1000. |
| Pages scroll sideways at 375 px | Long words wrap, tabs and wide tables scroll inside themselves, the surveys list hides 3 columns, sign-in card fits. |
| Sign-in limit per address locks everyone behind a proxy | 10 failures per account per address, 100 per address (15 min). |
| Demoting yourself leaves stale UI | Your own PATCH result updates the top bar and routes at once. |

QA's `apps/web/tests/qa-api.test.mjs` and `qa-ui.test.mjs` are committed with the former `todo` bugs as real tests (run by hand, see their headers). `npm test`: 89 tests, 88 pass, 1 skipped; `npm run test:ui`: 10/10.

## 1 Dec 2026: QA retest fix, email and answer collection (Dinuka: email, collection links, then exports)

**QA retest (all 16 earlier bugs verified):** the one new bug, duplicating a survey whose title is at the 1000-character limit failed (`" (copy)"` pushed it over), is fixed: the copy's title is shortened with "…" (never splitting a surrogate pair). Regression test in the storage suite.

**Email (your own mail server):**
- Store: edit/remove mail accounts (credentials merged, a login change clears "verified"; removal refused while emails wait), contact lists (counts, rename, delete, remove members), contacts (search, paging, suppression state, GDPR erase), campaigns (list with counts, edit/delete drafts, `done` when nothing is left to send), retry failed emails (attempts reset, suppressed skipped), cancel one queued email, unsuppress (manual and bounce only; people who unsubscribed or complained must opt in themselves).
- Retries: temporary SMTP errors (4xx) wait 1, 4, 16, 64 min (5 tries); 5xx fail at once; 550 also suppresses the address (bounce). Unchanged, now tested over real SMTP.
- `SmtpSink` (packages/mail): a small local SMTP server for tests and for trying campaigns without real mail: `npm run mail:sink` (127.0.0.1:2525, any login; add an "Any SMTP server" account with TLS off).
- MCP, 14 new tools: `update_mail_account`, `remove_mail_account`, `list_contact_lists`, `list_contacts`, `rename_contact_list`, `remove_from_list`, `delete_contact_list`, `delete_contact`, `list_campaigns`, `get_campaign`, `update_campaign`, `delete_campaign`, `retry_failed_emails`, `cancel_email`, `unsuppress_email`; `email_queue_status` lists all rows with times. On the web, account, suppression and erase tools are admin-only.
- Web UI **Email** section: Campaigns (list; new/edit draft with merge-tag help, schedule, planned reminder; preview in a sandboxed frame; Send with the recipient count; pause/resume/cancel; send reminders; retry failed; queue table with retry/cancel per email; "Process queue now" for admins; refreshes while sending), Contacts (lists sidebar, CSV import by file or paste with header detection, `,` `;` or tab, quoted fields, consent source required, search, remove from list, erase), Mail accounts (provider presets with notes, host/port/TLS, test login with an optional test email, edit, remove), Unsubscribes (list, search, add manual, remove manual/bounce).

**Answer collection:**
- Collection rules from the survey settings, read from the **draft** so they apply at once without re-publishing: `closeAt`, `responseLimit` (new responses stop; a respondent who already started may finish), `identification` (anonymous = default: responses keep no contact/invite link, the invitation is still marked answered; optional; required = only invitation links), `oneResponsePerPerson` (per invitation link; per device for open links), `savePartial`.
- Personal links (migration 4, table `survey_links`): one token per contact of a list, for SMS/WhatsApp/print; fills the contact's hidden fields, marked when used. Invitation tokens are now checked against the survey (a token from another survey counts as none).
- Public API: `GET /api/public/surveys/:id` answers 410 with the reason (closed, close date, limit), 403 for invitation-only without a valid token, 409 when the invitation was already used (one response per person).
- MCP, 5 new tools: `get_share_links` (link, link with hidden fields and `lang`, iframe embed code, collection status), `set_collection_settings`, `create_personal_links`, `list_personal_links`, `delete_personal_links`.
- Web: the **respondent page** `/s/:id` (no sign-in; `?t=` invitation, `?<hidden field>=value`, `?lang=`; theme colours, font, logo; language switch; required checks in the browser and on the server; saves each page as a partial and resumes after a reload on the same device; server ending and redirect; "already answered"; closed/invitation-only messages). It shares one runner with the Preview tab. Respondent pages may be embedded (`frame-ancestors *`), the admin app may not.
- Web: **Collect** tab per survey: status and why it isn't taking responses, share link with copy/open and a builder for hidden fields and language, embed code, collection settings, personal links (create per list, table, CSV download), the survey's email campaigns.
- Bug found while testing: a partial save (`finished: false`) was stored as complete when the remaining questions were optional, so the next page's save failed with 409. Fixed with a regression test.

Tests: `npm test` 98 (97 pass, 1 skipped: server engines need Docker); `npm run test:ui` 17/17 (`ui.test.mjs` 10, new `collect.test.mjs` 7: SMTP account against the sink, CSV import, a campaign with a 451 retry, one-click unsubscribe, phone widths, the respondent page with resume, Collect tab with personal links and rules). Screenshots: `docs/screenshots/web-email-*.png`, `web-collect.png`, `web-respond-*.png`. MCP: 81 tools.

**QA chunk 12 (email):** `npm run mail:sink` in one terminal, `WEXMIRA_SECRET=<16+ chars> npm start` in another. In the UI: add an "Any SMTP server" account (127.0.0.1, port 2525, TLS off), test it, try a wrong host/port; import contacts by CSV (Sinhala/Tamil names, quoted commas, `;` separators, duplicates, bad emails, an unsubscribed address); campaign drafts (merge tags, unknown tags, no `{{survey_link}}`, schedule in the past/future), preview, send, pause/resume/cancel, reminders, retry and cancel single emails; unsubscribe via the email's link (GET page and one-click POST) and check it never gets mail again; roles (viewer reads only, editor can't touch accounts/suppressions/erase). Same through MCP with the new tools. To test failures, run the sink from code with `rcptReply` (see `apps/web/tests/collect.test.mjs`).

**QA chunk 13 (collection):** respondent page on a phone width and desktop: every question type, required/validation messages, back button, reload mid-way (resume), languages (`?lang=si`), hidden fields from the link and from invitations (invitation wins), endings with redirect, closed/limit/close-date/invitation-only/already-answered pages; Collect tab settings against `get_share_links`; personal links (create twice, CSV, withdraw with `delete_personal_links`, a token from another survey); anonymous vs optional vs required (check `contactId` in `list_responses`); embed the iframe code in a local HTML file.

## 1 Dec 2026: exports (CSV, Excel, SPSS) with options, MCP tools and an Export page

- One set of options everywhere (MCP `export_responses`, the new `preview_export` and `get_codebook`, and the web download `GET /api/surveys/:id/export`): `status`, `since` / `until` (last change; the web page's "To" date includes the whole day), `version`, `language` (variable and value labels in another language), `questions` (a panel id brings its questions; hidden fields and calculated variables always stay), `meta` (response id, status, times, language), `labels` (CSV/XLSX: answer labels instead of codes), CSV `header: labels` (question text as the header row). Bad options are 400 on the web route (unknown status, bad date, unknown question, missing translation, bad format).
- `get_codebook`: the variables of the file (name, label, type, measure, value labels), identical in all three formats. `preview_export`: count, columns and the first rows.
- Web: **Export** tab per survey: format cards (CSV, Excel, SPSS), status chips, date range, question picker, metadata, codes/labels, header text, label language, live preview (count, columns, first 5 rows) and the codebook; downloads with the session cookie (viewers too).
- Checked: the browser test downloads all three; the CSV text, the workbook's three sheets (read with exceljs) and the .sav (read with pyreadstat: column names, row count, value labels) match the options.
- Databases: storage suite 11/11 and MCP end-to-end 9/9 on PostgreSQL 16 (`npm run test:engines -- --only postgres`; container and volume removed afterwards, the pre-existing postgres:16 image kept). MySQL, MariaDB, SQL Server and CockroachDB were not re-run, to avoid pulling about 4.5 GB of images again (Docker's disk image doesn't shrink without a Docker Desktop stop); migration 4 and the new queries use the same Kysely builders as the earlier migrations.

Tests: `npm test` 101 (100 pass, 1 skipped); `npm run test:ui` 18/18 (`ui.test.mjs` 10, `collect.test.mjs` 8). QA's hand-run suites: `qa-api.test.mjs` 18/18, `qa-ui.test.mjs` 14/14. MCP: 83 tools. Screenshot: `docs/screenshots/web-export.png`.

**QA chunk 14 (exports):** for every question type and status, compare the Export tab's preview, `preview_export`, `get_codebook` and the three downloaded files (open the .sav in PSPP or with pyreadstat; the .xlsx in Excel/LibreOffice); date range edges (time zones, the "To" day), question picks including panels and dynamic panels, labels in si/ta, formula-looking answers (must stay text), empty results, very long texts, the API route's error messages, and the same options through MCP.

## 1 Dec 2026: QA fixes (email, collection, exports) and SurveyJS-parity milestones

**QA report fixes** (all 6 minor bugs of the 1 Dec email/collection/export QA run, each with a regression test):
1. `preview_campaign_email` with an email merges that contact's name and attributes (`contactFound` says whether it exists).
2. The text/plain part of invitations is made from raw values, not from the escaped HTML (`Tom & Jerry` stays as typed); `htmlToText` decodes the common entities.
3. A client-chosen UUID is used for a response's first save, so a double-clicked Submit gives one response and a 409 (the respondent page picks the id up front); a racing insert on a database server is mapped to 409 too.
4. `.sav` text is formula-safe like CSV and XLSX.
5. A date question exports as a real date: SPSS DATE11, an Excel date cell, YYYY-MM-DD in CSV.
6. Multiple choice: "seen, nothing ticked" is 0 in every option column, "never shown" is missing (the engine reports `skipped`, kept in the response's meta).

**Creator (web, M3 pulled forward):**
- Toolbox with all 25 question types (grouped; click adds after the selection, drag drops at a spot), drag and drop to move questions between pages and into panels and dynamic panels.
- Property panel for the selected question or page, generated from the format's JSON Schema, so every field of every type is editable: localized texts (current language, default shown), numbers, enums, colours, nested settings, a list editor for options/rows/columns/items/validators (reorder, bulk edit, "more" per entry), JSON boxes for answer-shaped values (defaultValue, correctAnswer), id rename (`rename_id`).
- Visual condition builder (question / variable / hidden field / expression, type-aware operators and value pickers, and/or groups, not) used by showIf/enableIf/requiredIf, rules and quotas.
- Type converter: `ops.convertQuestion` + MCP **`convert_question`** (keeps texts, conditions, validators; options between choice types; rows between matrices; panel ↔ dynamic panel). `ops.questionTemplate` gives the smallest valid question of each type.
- Logic tab: rules per page with an if/then editor (jump, end, set/add/compute variable, pre-fill), edit, reorder, remove; quota add/edit/remove; variables and hidden fields add/remove.
- Theme tab: preset swatches, every theme field and the behaviour settings with a live preview; light/dark/minimal presets now apply on the respondent page and in Preview.
- Translations tab: languages (add/remove, e.g. si, ta), side-by-side key/source/translation table with missing-only filter and progress, CSV export/import.
- JSON tab: edit, parse status, Check (`validate_survey` with paths), Save (`replace_survey` with the revision check), download.
- Undo/redo of the session's edits (buttons, Ctrl+Z / Ctrl+Shift+Z), cleared when someone else (an agent) changes the survey.

**Runner:** respondent UI strings and validation messages in English, Sinhala and Tamil (`schema/ui-strings.ts`, see docs/LOCALIZATION.md); new inputs for matrix_dropdown (per-column dropdown, text, number, checkbox, rating, choices), matrix_dynamic (add/remove rows), dynamic_panel (entries with per-entry conditions, `{{panel.index}}` titles) and a signature pad; the last page's button says Submit even while answers still need fixing (was "Next").

**Dashboard (M5 pulled forward):** `exports/analytics.ts` (own maths: t and Wilson 95% intervals, NPS interval, chi-square p-value via the regularized gamma function, two-proportion z-tests with column letters, Unicode word counts). Filters are survey Conditions. MCP: **`analyze_question`**, **`crosstab`**, **`nps_by_segment`**, **`open_text_table`**, **`list_dashboards`**, **`save_dashboard`**, **`delete_dashboard`** (dashboards live in `metadata.dashboards`). Web **Dashboard** tab: a chart per question (bars, columns, pie, doughnut, histogram, gauge, stacked, word cloud, tables; own SVG with text alternatives), click a bar/slice/cell/word to filter every chart, status picker, NPS and CSAT gauges with intervals, cross-tab builder with significance letters and chi-square, NPS by segment, saved views.

**PDF generator (M6 pulled forward):** new package `@wexmira/pdf`: print HTML for the paper questionnaire (numbers, option codes, boxes, scales, matrices, dynamic tables and panels, signature box, routing and display conditions as interviewer notes), one filled response (answers marked, piped values filled in) and a results report (NPS/CSAT with intervals, bars, matrices, words); printed with the installed Chrome/Edge through playwright-core (no download, JavaScript off), A4/Letter, landscape, header and page-numbered footer. Sinhala and Tamil are real shaped text (checked with pdftotext). MCP **`export_pdf`** (MCP only: writes a file); web route `GET /api/surveys/:id/pdf` with buttons on the survey page (per language), the response drawer and the Dashboard (filtered report). Fillable AcroForm PDFs (pdf-lib) are still to do.

Tests: `npm test` 128 (127 pass, 1 skipped: server engines need Docker); `npm run test:ui` 31/31 (new: `creator.test.mjs` 4, `logic.test.mjs` 2, `editor.test.mjs` 4, `runner-types.test.mjs` 1, `dashboard.test.mjs` 2). QA's suites committed: `qa-mail-collect` 12, `qa-exports` 7, `qa-ui-email` 3 (hand-run). MCP: 92 tools.

**QA chunk 15 (Creator):** every toolbox type on every container (page, panel, dynamic panel), the property panel for each type (save, clear, invalid values, other languages), list editor (reorder, bulk edit keeping ids, "more" settings such as option showIf), condition builder for each question type and operator (between, includes*, matrix rows, variables, hidden fields, expressions), converter between all pairs (what is kept), rename, drag and drop, undo/redo across tabs, JSON tab with broken and valid JSON, two browsers (or an agent over MCP) editing at once.
**QA chunk 16 (logic, theme, translations):** rules on every page (jump targets, endings, variables, pre-fill), reorder and check with `simulate_response`; quotas with early checks; theme presets on the respondent page (dark mode contrast, minimal), logo, radius, fonts; translations to si/ta, CSV round trip with Excel (BOM, quotes, newlines), the respondent page in Sinhala and Tamil (buttons, required and validation messages).
**QA chunk 17 (runner types, dashboard):** matrix_dropdown / matrix_dynamic / dynamic_panel / signature on phone and desktop, min/max rows and entries, required cells, resume after reload; dashboard numbers against exports (counts, %, NPS, CSAT, means), intervals against a stats tool, cross-filtering combinations, cross-tab letters and chi-square against SPSS/PSPP, saved views via MCP and web.
**QA chunk 18 (PDF):** blank/response/results PDFs for every question type, si/ta texts, long texts, page breaks, A4/Letter/landscape, logo, filters on reports, a missing browser (`WEXMIRA_CHROME` pointing nowhere gives a clear 400), `export_pdf` paths.

## 1 Dec 2026: v0.1.0-rc.1 (first release candidate)

QA's final run gave a GO (131 tests: 130 pass, 1 skipped; `test:ui` 31/31; all QA suites green). Open points fixed: README tool count (92) and test-count caption, the `qa-ui-email` sign-in race (it checked "Sign out" before the session check finished; now waits for either state), an empty stray `wexmira.db` removed. Fresh-install check on a new clone of GitHub main in an empty temp folder: `npm install` (1.5 min), `npm test` 131 (130 pass, 1 skip), `npm start` serves the UI and `/api/auth/state`, the MCP server answers `initialize` with 92 tools and runs `create_survey`/`list_surveys`, `npm run test:ui` 31/31; temp folder deleted. New: README quick start (one-command start, MCP config for Claude Code, Antigravity and Codex CLI, databases, email setup), `.env.example` read by `npm start`, `npm run dev:api` and `npm run mcp` (`--env-file-if-exists`, so Node 22.9+), portable `examples/mcp` paths. All workspace versions are 0.1.0-rc.1 and the MCP server reports its package version. Tag `v0.1.0-rc.1`.

## 1 Dec 2026: admin dashboard and survey versioning (Dinuka: "fully fledged admin dashboard", "multiple published versions plus draft mode")

**Survey versioning:**
- Draft mode: every edit is saved to the draft at once (autosave); **Save draft** (`save_draft`, `POST /api/surveys/:id/draft`) records a checkpoint with a note and can replace the whole draft. Respondents always get the **live** version; the survey page shows "unpublished changes" when the draft differs from it.
- **Publish** makes a new immutable version (always highest + 1, also after a roll-back) with note, date and author (`survey_versions.published_by`); `publish_survey` also says whether the content was unchanged.
- **Versions tab**: every version with its responses (link to the filtered Responses tab), **compare** any two or a version and the draft (`compare_versions`, `/compare`; own diff in `packages/schema/src/diff.ts`: pages, questions incl. panels, endings, quotas, variables, hidden fields, settings, theme, welcome; added / removed / changed with fields before → after / moved), **preview** any version (`get_version`), **make live** (roll back; `restore_version` target `live`), **restore to draft** (target `draft`), **unpublish** (`unpublish_survey`: link stops, versions and responses stay; making a version live or publishing brings it back), and the **history** (`survey_events`: publish, switch, restore, unpublish, save_draft with actor and note).
- Responses keep the version they answered (partial responses continue on theirs); **filter by version** in `list_responses`, the Responses tab, `/api/surveys/:id/responses?version=` and exports (`versions` filter); `response_summary.byVersion`.

**Admin dashboard (`/admin`, admin role):** overview (key numbers, completes per day, top surveys, recent activity, system), General, Database, Email, Users & roles (with a permission matrix), API keys & MCP tokens, Security, Storage & uploads, Exports, Themes, Localisation, Audit log, System health.
- **Settings** (`packages/db/src/settings.ts`, table `settings`): 34 settings in 7 groups; effective value = environment variable (read-only in the UI) > database > default; secrets (bounce webhook secret) are encrypted with `WEXMIRA_SECRET` and write-only (masked, replace or clear). Wired in: instance name, logo and brand colour (top bar, sign-in page), date format, base URL and export folder (read at start), password length / letters+digits, session hours, failed sign-in limit, email "pause all sending", attempts before failing, hard-bounce suppression, unsubscribe headers, defaults for new mail accounts (rate, daily limit, from name, reply-to), defaults for new surveys (language, time zone, theme preset, colour, branding). Storage settings (upload folder, size, types) are stored for the coming file uploads.
- **Database page**: engine, how it is configured, migrations with dates, rows per table; connection form for all 6 engines (or a URL) with **Test connection** (no password ever returned); **Copy all data** into the tested empty database (row counts compared) plus step-by-step switch instructions; **JSON backup** download and **restore** (confirm by typing RESTORE, safety backup first, everyone signed out). CLI: `npm run db:copy -- <url>` / `-- --backup file.json`. Code: `packages/db/src/transfer.ts`.
- **Email page**: whole queue with status filters, retry one / all failed, cancel, "send due now", pause/resume all sending; mail accounts (SMTP, Gmail and other presets, test email); limits and defaults; bounces and unsubscribes; **bounce webhook** `POST /api/hooks/bounce?secret=`.
- **API keys and MCP tokens** (`api_keys` + role, kind, prefix, expiry, revocation; only a SHA-256 hash stored): API keys work as `Authorization: Bearer wxk_…` with their role; MCP tokens open the new **remote MCP endpoint `POST /mcp`** (Streamable HTTP, stateless), showing only the tools the token's role may use (file-writing tools need admin). The token is shown once with the `claude mcp add --transport http` command.
- **Audit log** page (filters, details) and **system health** (app/Node versions, uptime, database and pending migrations, queue sizes, rows per table, memory, free disk).
- MCP: `get_settings`, `update_settings` (refuses secrets), `admin_overview`, `system_health`, `list_audit_log`, `test_database_connection` (admin-only on the web). **103 tools** (was 92).
- Storage: migration 5 (`settings`, `survey_events`, version author/source, draft checkpoint columns, token columns, index on responses(survey_id, version)); all additive, so the running instance's data (the Brightcart sample) is kept.

**Checked:**
- `npm test`: **149 tests, 148 pass, 1 skipped** (server engines need Docker). New: diff (3), storage suite (versions, settings, tokens, backup/restore/copy: 4, so they also run on every engine), MCP e2e (versions, admin tools: 2), worker (pause, attempts, bounces, account defaults: 1), API `admin.test.ts` (8: roles, settings, bounce hook, version routes, overview/health/audit, database test/backup/copy/restore, tokens with a real MCP client over HTTP).
- `npm run test:ui`: **43 browser tests** (new `versions.test.mjs` 4, `admin.test.mjs` 8).
- **PostgreSQL by hand**: a snapshot of the live `wexmira.db` (Brightcart survey, 10 responses) copied with `npm run db:copy` into a temporary `postgres:16` container: counts matched, publish / switch live / events worked there; the storage suite (15/15) and the MCP e2e (11/11) also passed on it. Container removed afterwards (the image was already on the PC and stays).
- Screenshots: `docs/screenshots/web-admin-*.png`, `web-versions*.png`, `sample-brightcart-versions.png`.

**QA chunk 19 (versions):** publish v1..v3 with notes from web and MCP at once (revision conflicts), compare every pair incl. panels, dynamic panels, translations and quotas (does the diff list every real change and nothing else?), make an old version live while respondents are mid-survey (partials must finish on their version), restore to draft then publish, unpublish/reopen, responses and exports filtered by version (column layout per version), viewer/editor permissions, the history, `save_draft` with a full survey, the REST routes.
**QA chunk 20 (admin):** every setting (valid, invalid, reset, env-fixed via `WEXMIRA_SETTING_*`), secrets never leaving the server (API, MCP, audit, backup), password and session rules, sign-in lock, email pause/retry/cancel with a real SMTP sink, bounce webhook, tokens (role limits on `/api/*` and `/mcp`, expiry, revoke), database test for each engine (wrong host, wrong password, non-empty target), copy SQLite → PostgreSQL/MySQL and switch, backup/restore round trip (incl. a backup from before migration 5), audit filters, health numbers, phone width.

## 1 Dec 2026: survey look for agents and people (Dinuka: "add images and backgrounds and design themes, welcome and end pages and the look of surveys through MCP")

**Format** (`packages/schema/src/survey.ts`, all optional, old surveys unchanged):
- Picture URLs (`ImageUrl`): https, a media library path `/media/<id>` or a small `data:image` URL; `javascript:`, `file:` and the like are refused (was any URL).
- `Background`: colour, gradient (linear/radial, angle, 2-8 stops), picture (position, fit cover/contain/repeat/auto, fixed, opacity, blur), overlay (colour + opacity). On the theme (page), a page, the welcome, end and closed pages, and the header band.
- `Theme`: + `mode` light/dark/auto with `dark` colours, `surfaceColor`, `mutedColor`, `borderColor`, `fieldColor`, `buttonTextColor`, `errorColor`, `headingFontFamily`, `fontUrl` (Google/Bunny Fonts only), `fontSize`, `spacing`, `cardWidth`, `cardShadow`, `button` {style, radius, uppercase, fullWidth}, `progressBar` {style bar/steps/text, position, colour, height}, `background`, `logoPosition`, `logoHeight`, `header` {title, subtitle, banner picture, background, colours, height, align}, `footer` {text, links}, `customCss` (checked by `checkCustomCss`, scoped by `scopeCss`, `packages/schema/src/css.ts`). Font names are limited to safe characters.
- Welcome / end pages: `image` (hero with alt, top/bottom/background), `blocks` (heading, text, image, button, divider, spacer, countdown), `buttons`, `background`, `align`; welcome `layout` standard/centered/split; end pages `redirectDelaySeconds` + `showCountdown`. New survey-level `closedPage`. Questions: `image` {url, alt, position above/below/left/right, width}.
- `look.ts`: `themeCss(theme, scope)` turns a theme into CSS (variables per mode, `prefers-color-scheme` for auto, layered backgrounds on `::before`/`::after`, scoped custom CSS). The respondent page, Preview/Theme/Screens tabs and the screenshot renderer all use it.
- Ops: `updateTheme` (deep merge, null removes), `setBackground`, `designWelcome` / `designEnding` / `designClosedPage` (merge or `replace`), `setQuestionImage`, `setOptionImage`, `mediaIds`, `designOf` / `applyDesign` (templates: end pages merge by id). Translations now include block texts, button labels, picture alt texts, the closed page, header and footer. Validation warns about pictures without alt text and plain-http pictures; version compare shows the closed page as its own area.

**Storage** (migration 6, additive): `media` (bytes as base64 text so all 6 engines, backups and `db:copy` carry them; SHA-256 dedupe; alt text; where it came from) and `themes` (saved themes and design templates). `packages/db/src/media.ts` recognises PNG/JPEG/GIF/WebP/AVIF/SVG by their bytes (never by name or Content-Type), reads the size in pixels, refuses > 12000 px sides and unsafe SVGs (script, on…=, entities, foreignObject/iframe/embed/object, outside href, @import). Settings: `storage.maxImageMb` (5), `storage.imageFetchPrivate` (off). `mediaUsage` finds drafts and versions that show a picture; delete is refused while used unless forced.

**MCP** (`packages/mcp/src/tools/look.ts`, 23 new, **126 tools**): `upload_image` (path for local stdio only, url, base64), `list_media`, `get_media`, `update_media`, `delete_media`, `get_survey_look`, `update_survey_theme`, `set_background`, `set_custom_css`, `design_welcome_page`, `design_end_page`, `design_closed_page`, `set_question_image`, `set_option_image`, `list_themes` (7 built-in + saved, or templates), `get_theme`, `create_theme` (from a survey, a theme or `basedOn`), `update_theme`, `delete_theme`, `apply_theme` (keep logo/header/footer/background/customCss/fonts), `save_design_template`, `apply_design_template`, `preview_survey_screenshot` (an MCP **image** content block + JSON; `format: html` gives the stand-alone page). URL fetches (`fetch-image.ts`): http/https only, the resolved address is checked at connect time (no DNS rebinding) against loopback/private/link-local/CGNAT/multicast, 3 redirects, size cap while reading, 15 s timeout. Over remote MCP (`/mcp`) and the web UI, `path` is refused.
- Screenshots (`packages/pdf/src/screenshot.ts`): headless Chrome (same as PDFs) loads the built web app's `/__preview` page on a private origin with the survey handed over in the page; `/media/` is answered from the database, so nothing must be published or running. Reports pictures that failed to load.

**API** (`apps/api/src/look.ts`): public `GET /media/:id(/:name)` (sandbox CSP, nosniff, ETag/304, 1-day cache), `/api/media` (list, upload base64/url, details, alt/name, delete with `?force=1`), `/api/themes` (+ `/api/templates`), `/api/surveys/:id/look`, `/apply-theme`, `/apply-template`, `/preview.png`, `/preview.html`. A closed survey's public endpoint answers 410 **with its closed page and theme**, so the respondent page shows the designed closed page. The page CSP allows Google/Bunny web fonts.

**Web:** **Media** page and picker dialog (upload several files, from URL, search, alt text, copy URL, where used, delete); picture fields in every property grid get **Choose…**; a block editor for content blocks. **Theme** tab rebuilt: built-in and saved themes, save as theme / design template, apply template, sections for colours, dark-mode colours, fonts, layout/buttons/progress bar, background, logo/header/footer, custom CSS with live problems, behaviour; live preview of any screen (welcome, each page, each end page, closed) with a "dark device" switch. New **Screens** tab: welcome, end (thank-you, screenout, quota-full) and closed pages, page backgrounds and question pictures, with a live preview. The respondent page draws all of it (`SurveyLook.tsx`: frame, header, footer, screens, blocks, countdowns, redirect countdown, question pictures; picture-grid image picker; progress bar styles).

**Checked:**
- `npm test`: **169 tests, 168 pass, 1 skipped** (server engines need Docker; was 149). New: `look.test.ts` (schema: CSS sandbox, theme format, theme CSS, design ops, warnings: 5), `media.test.ts` (sniffing, SVG safety, base64: 3), storage suite "media library and saved themes" (so it also runs on every engine), MCP e2e `look.test.ts` (5, incl. a real screenshot returned as an MCP image), API `look.test.ts` (6: public picture headers, roles, REST themes, the closed page, remote MCP can't read files, preview.png/html).
- `npm run test:ui`: **47 of 47** (was 43); new `look.test.mjs` (4: media library, Theme designer with the picker and the CSS sandbox, Screens designer, the respondent page incl. the designed closed page on a phone).
- QA's own suites (qa-ui, qa-parity-ui, qa-ui-email, qa-fixes, qa-parity, qa-api): 67 of 67 after one fix they caught (dark-mode error text on the light error box: `--error-bg` per mode).
- **PostgreSQL**: `npm run test:engines -- --only postgres`: storage suite 16/16 (incl. media and themes) and MCP e2e 11/11 in a temporary `postgres:16` container, removed afterwards (the image was already on the PC and stays).
- Local instance (:8787) restarted on the new build; migration 6 applied to `wexmira.db` (Brightcart survey and its 10 responses kept; snapshot first: `backups/wexmira-before-look-20261201.db`).
- Real renders: `npm run look:demo` → `docs/screenshots/look-*.png`; designer captures `web-media-library.png`, `web-theme-designer.png`, `web-screens-designer.png`, `web-respondent-look.png`.

**QA chunk 21 (look and design):**
1. `upload_image` from a path, a URL and base64 for every type (PNG, JPEG, GIF, WebP, AVIF, SVG); renamed non-pictures (.exe, .pdf, HTML as .png), huge pixel sizes, files over the limit (change `storage.maxImageMb`), unsafe SVGs (script, onload, external href, foreignObject, entities), URLs to localhost/10.x/192.168.x/169.254.169.254/IPv6 loopback and redirects to them (must be refused unless `storage.imageFetchPrivate`), `path` over `/mcp` and `/api/tools` (must be refused), duplicates.
2. `/media/<id>` headers (CSP sandbox, nosniff), opening an SVG directly in the browser (no script runs), delete guards (draft, published versions), `force`.
3. Every theme field through `update_survey_theme` and the Theme tab; mode auto on a dark device; web fonts; custom CSS escapes (try to style the admin app or the embedding page, `@import`, `url(http:…)`, `position: fixed`, backslash escapes, `</style>`).
4. Backgrounds on every target; welcome layouts; end pages with blocks, buttons and redirect countdown (0 s, 120 s); quota-full end page reached by a real quota; the closed page by status closed, close date and response limit; countdown blocks in the past.
5. Question pictures in every position on phone and desktop; image-picker answers with and without labels; alt texts read by a screen reader; translations of the new texts (get_translations keys, Sinhala and Tamil on the respondent page).
6. Saved themes and templates (names, apply with keep, apply a template onto a survey whose logic ends at other end pages), built-ins can't be edited or deleted.
7. `preview_survey_screenshot` for every screen, device, colour scheme, language, `source` draft/live/version, `format` html/both, a broken picture URL (listed in brokenImages); the REST preview routes; viewer role.
8. Versions: look changes show in `compare_versions`, publish, restore to draft and make an old version live bring the old look back; responses keep working.

**QA chunk 21 fixes (1 Dec 2026, tested at `40b793f`):** all 8 bugs and the smaller points (QA21-8 together with the redesign task's 9bf4f65, which added `textOn`; this adds pure black for mid-tones that reach only ~4.4:1 with white or near-black), QA's `apps/web/tests/qa-look.test.mjs` committed with every todo turned into a test (22/22).
- QA21-8 (major, accessibility): button text (`--on-brand`) is picked by contrast with the primary colour (white or near-black, ≥ 4.5:1) in light, dark and auto modes unless the theme sets `buttonTextColor`; `validate_survey` warns when a set colour is below 4.5:1.
- QA21-1: custom CSS refuses `+`/`~` right after `html`, `body`, `:root` (also `:has(+ …)` on the root). QA21-2/3: cut-off PNGs are a 400, 0 px pictures refused. QA21-4: SVG check catches `<x:script>`, `<h:iframe>` and `/onclick=`. QA21-5: `/api/tools/upload_image` and `/mcp` accept bodies up to the Storage limit; base64 checked on decoded bytes. QA21-6: end-page `redirectUrl` http(s) only (schema, tool, SurveyJS import, respondent page). QA21-7: `/media/<id>` pictures missing from the library are warned about by every edit, `validate_survey`, `publish_survey` and saved themes.
- Smaller points: UNC paths refused for `upload_image { path }`; duplicate upload with a new alt points to `update_media`; `design_end_page` names a newly created end page (kind complete); `design_closed_page` notes the live version keeps its closed page until publish; forced `delete_media` names the published versions now broken; Unicode file names kept; screen messages and text blocks max 20,000 characters per language.
- Not changed (by design, noted for an admin switch later): https `url()` and `@font-face` in custom CSS can reach third-party hosts.

## 1 Dec 2026: customisable dashboard layouts (Dinuka: "choose the width and height of each widget and add containers")

**Format** (`packages/schema/src/layout.ts`, optional, old dashboards unchanged): a saved dashboard may carry `layout`: grid `columns` (12), `rowHeight` px (40), `gap` (12), `width` full/fixed + `maxWidth`, `breakpoints` (tablet 6, phone 1 columns), and `items`: **widgets** (`chart`, `nps`, `kpi` with metrics responses/completion_rate/nps/csat/ces/mean/answered/top_option, `table`, `crosstab`, `nps_segment`, `text`, `image`) and **containers** (`section`, `card`, `row`, `column`, `tabs`; title, inner `columns`, background, text colour, padding, collapsible/collapsed) holding items of their own, nesting up to 3 containers deep (200 items max). Every item has `x`, `y`, `w`, `h` in grid cells and optional `at.tablet` / `at.phone` places (or `hidden`). Containers without `h` grow to fit. Pure functions shared by the web editor, MCP and the PDF: `normalizeLayout` (defaults, clamping, push-down so nothing overlaps; the item just moved keeps its place), `resolveLayout(layout, breakpoint)` (rows/columns/tabs placement, auto heights, tablet/phone reading-order flow), `addLayoutItem`, `updateLayoutItem`, `moveLayoutItem` (place, container, order, per breakpoint), `resizeLayoutItem` (`fullWidth`, `autoHeight`), `duplicateLayoutItem`, `removeLayoutItem` (`keepChildren`), `compactLayout`, `setLayoutOptions`, `layoutOutline` (the text grid agents read), `layoutProblems` (widgets checked against the survey). `dashboardLayout()` makes a layout from a dashboard's questions/cross-tabs/segments when it has none; `renameId` follows question, row, column and segment references inside layouts. The layout lives in `metadata.dashboards[]`, so it is part of the draft, published versions and `compare_versions`.

**Numbers:** `packages/exports/src/dashboard-data.ts` `dashboardData()` computes every widget of a layout in one go (question analyses, cross-tabs, NPS by segment, KPI values) on the filtered base; a broken widget gets its own error, the rest still show.

**Storage:** migration 7 `dashboard_shares` (only the SHA-256 of a `wxd_…` link token, label, expiry, revoke, views; deleted with the survey; in backups and copies).

**MCP** (`packages/mcp/src/tools/layout.ts`, 16 new, **142 tools**): `get_dashboard_layout`, `set_dashboard_layout` (null = back to generated), `set_layout_options` (columns, row height, gap, width, tablet/phone columns, compact), `add_widget`, `add_container` (`moveItems`), `update_layout_item`, `set_widget_size`, `move_widget`, `duplicate_layout_item`, `remove_layout_item`, `dashboard_data` (also for an unsaved layout), `preview_dashboard_screenshot` (MCP image at 1280/820/390 px), `export_dashboard_pdf` (MCP only: writes a file), `share_dashboard`, `list_dashboard_shares`, `revoke_dashboard_share`. Renderer: `packages/pdf` `renderDashboard` loads the web app's `/__dashboard` page in headless Chrome (shared helper with the survey screenshots), PNG or landscape-A4 PDF scaled from the desktop grid.

**API** (`apps/api/src/dashboards.ts`): `/api/surveys/:id/dashboards` (+ `/:did/layout` GET/PUT, `/data`, `/pdf`, `/preview.png`, `/shares` GET/POST), `DELETE /api/surveys/:id/dashboard-shares/:shareId`; public `GET /api/share/dashboards/:token` (layout + numbers only, no survey JSON) and `/pdf`.

**Web** (`apps/web/src/components/dashboard/layout/*`): a saved dashboard (Dashboard tab › View) shows its own grid, picking desktop/tablet/phone from the width; **Edit layout**: toolbar (screen size, Add to, + Widget, + Container, Compact, Undo/Redo, Discard, Save layout), drag by the ⠿ grip, resize by right/bottom edge or corner (snaps to cells, others pushed down live), keyboard (arrows, Shift+arrows, Delete, Ctrl+D, Esc), inspector (fields per type, X/Y/W/H numbers per screen size, Full width, Fit contents, Hide on tablet/phone, Automatic place, Inside container, Earlier/Later, Duplicate, Delete, Ungroup, colours, padding, grid options). **Share** dialog (create with label/expiry, copy once, views, revoke), **PDF** button, read-only page `/share/d/:token`. Built from the shared card/tab/chip/modal classes and `charts.tsx`, with its own `layout.css` on the design tokens (works with the redesign's light/dark tokens). "All questions" keeps the explorer (cross-tab builder, NPS by segment); "Save as dashboard" then opens the new dashboard in its generated layout.

**Note for the redesign task (5dcac2):** it was editing the web app at the same time. My commits only touch new files plus small hunks in `App.tsx` (2 routes), `Dashboard.tsx` (3 lines: a saved dashboard returns `<LayoutDashboard …/>`), `package.json` (test:ui + `dashboard:demo`) and `README.md`; their uncommitted edits in those files are kept in the working copy. `components/dashboard/layout/widgets.tsx` has its own `QuestionChart`/`CrossTable`/`NpsBar` copy (the explorer in Dashboard.tsx still has its own); merge them when the redesign is done.

**Checked:**
- `npm test`: **186 tests, 185 pass, 1 skipped** (was 169). New: schema `layout.test.ts` (6: first-free-spot, push-down, clamping, compact, containers of every kind, collapse, nesting limits, tablet/phone flow and own places, duplicate, options, outline, generated layout, checks, renames), exports `dashboardData` (1), storage suite "read-only dashboard links" (1, so it runs on every engine), MCP e2e `layout.test.ts` (5, incl. a real screenshot and PDF), API `dashboards.test.ts` (4: roles, REST layout, numbers, filters, public link + revoke, PDF/PNG).
- `npm run test:ui`: **50 of 50** (was 47); new `dashboard-layout.test.mjs` (3: numeric width, corner-drag resize, grip-drag move, keyboard + undo, section with a text widget, phone-only height, save, PDF, read-only link in a fresh browser, revoke). The old `dashboard.test.mjs` still passes.
- QA's own suites: 108 tests, 100 pass, 0 fail, 8 todo (open bugs BUG-QA21-1..7 from QA's look report, not from this change).
- Real renders: `npm run dashboard:demo` → `docs/screenshots/dashboard-layout-{desktop,tablet,phone}.png` and `dashboard-layout-grid.txt`; editor captures `web-dashboard-layout-editor.png`, `-view.png`, `-phone.png`, `web-dashboard-share.png`, `web-dashboard-shared.png`.

**QA chunk 22 (dashboard layouts):**
1. Editor: drag/resize every widget and container type at the grid edges (column 0, last column, very tall), fast drags, drags that end outside the canvas, keyboard only (Tab to an item, arrows, Shift+arrows, Delete, Ctrl+D), undo/redo chains, Discard with unsaved changes, leaving the page with unsaved changes.
2. Containers: every kind inside every kind up to the depth limit (and one deeper: refused), moving items in and out (Inside select, MCP `move_widget parent`), Ungroup, collapse while viewing vs. while editing, tabs with 1 and 10 items, empty containers, background/text colours (contrast in dark mode).
3. Screen sizes: tablet/phone flow, own places and sizes, hidden items, grid options (1, 5, 24 columns; tablet/phone columns), fixed vs full width, resizing the browser window across 600 px and 1000 px.
4. Data: every KPI metric (incl. top_option with an option id, completion rate with partials), filters by clicking chart parts, status checkboxes, widgets for questions removed from the live version (widget error, rest still works), unsaved-layout numbers in the editor.
5. MCP: every layout tool's errors (unknown ids, wrong question types, bad patches through `update_layout_item`, `expectedRevision` conflicts), `get_dashboard_layout` text grid matches the web, `set_dashboard_layout null`, layouts in `compare_versions` and after `restore_version`, `renameId` of a question used in widgets.
6. Sharing: links with/without expiry, revoke, a revoked or expired link (page and PDF), what a link exposes (open text tables only), view counts, viewer role can't share, links after the survey or dashboard is deleted.
7. PDF and screenshots: long dashboards (page breaks), Sinhala/Tamil text, images from the media library, `preview_dashboard_screenshot` at every breakpoint, REST `preview.png`.

## 1 Dec 2026: web app redesign (Dinuka: "design the Wexmira UI more elegantly")

**Design system** (`apps/web/src/styles/`, imported in order by `styles.css`): `tokens.css` (colours for light and `[data-theme="dark"]`: one indigo accent `--brand-base` #4c4fd9 from which hover, soft, line, ink and the dark-mode accent are derived with `color-mix`, so **Admin › General › Brand colour** recolours everything; calm cool neutrals; status pairs ok/warn/danger/info/violet/neutral with AA contrast in both modes; Inter Variable for the interface and Fraunces (optical size axis) for display headings, both bundled via @fontsource-variable so nothing loads from outside; type scale 12/13/14/16/20/26/32; spacing `--s-1..8` on an 8 px grid; radii 6/10/14/20; four soft shadows; motion tokens, all motion off with `prefers-reduced-motion`), then `base.css` (elements, messages, buttons, fields, focus rings), `shell.css`, `components.css`, `charts.css`, `survey.css` (respondent page and survey look) and `responsive.css` (desktop, icon-rail tablets 721–1080 px, phone drawer ≤ 720 px). Icons: lucide-react (ISC).

**App shell** (`components/Shell.tsx`): sidebar with icons (Surveys, Email, Media, Users and Admin for admins), top bar with breadcrumbs (survey titles via `useCrumbLabel`, survey tabs and admin sections named from `SURVEY_TABS` / `ADMIN_SECTIONS`), **quick search** (combobox over surveys and pages incl. admin sections; Ctrl K or /; arrows, Enter, Esc), the light/dark switch (`prefs.ts`: light, dark or same as device, kept in localStorage as `wexmira.theme`, applied before the first paint; respondent pages `/s/:id`, `/__preview` and `/__dashboard` never get it) and the user (avatar, name, role, Sign out). `components/ui.tsx`: `Skeleton`, `SkeletonLines`, `PageSkeleton`, `EmptyState`, `ToastProvider`/`useToast` (polite live region; errors use role alert; pause on hover), `ThemeToggle`.

**Pages:** sign-in with a brand panel; surveys list with a create bar on top, status tabs with counts, row icons, loading rows and an empty state; survey header with the title in the breadcrumbs, icon undo/redo, Save draft and Publish answering with **toasts**, the respondent link with copy and open buttons, tabs grouped into build | collect and analyse; admin section menu with icons; empty states for responses, campaigns, contacts and pictures; skeletons instead of "Loading…"; KPI cards with a tone strip; charts in a matching palette (pie slices separated by the card colour, gauge bands softened); dark mode everywhere incl. tables, pills, diff tags, editors and the dashboard layout editor (which already used the tokens).

**Default survey look** (`packages/schema/src/look.ts`, used by the respondent page, previews and `preview_survey_screenshot`): refined light and dark base colours, spacing normal 32 px padding / 18 px gap (compact 18/12, relaxed 44/26), a layered soft shadow, headings in `--heading-font` (the theme's `headingFontFamily` or `fontFamily`, else the display serif), roomy answer tiles with a clear selected state, 44 px buttons and scale buttons, soft focus rings, a faint glow of the survey colour behind the card (zero specificity, so any theme background replaces it). Existing themes keep their own colours and fonts.

**Contrast fix (QA BUG-QA21-8):** when a theme does not set its button text colour, `themeColors` picks white or near-black by WCAG contrast with the button colour (`contrast`, `textOn` in `look.ts`), in each mode; the web app does the same for the Admin brand colour (`--on-brand-base`). QA's todo test for it now passes.

Nothing in the behaviour changed: every label, role, heading and button name the tests use stays the same. Selector changes: the brand is in `.sidebar` (admin test updated); the old in-page `.crumbs` line moved into the top bar; status pills keep their lower-case text. A 600-character survey title wraps in the header (only the header's action buttons stay on one line).

**Checked:**
- `npm test`: **186 tests, 185 pass, 1 skipped** (the server-engine suite needs Docker); `look.test.ts` checks button text by contrast.
- `npm run test:ui`: **51 tests** (47 + the dashboard agent's 4 layout tests), all pass: 47/47 and 49/51 in full runs while other agents were running their suites at the same time; the 2 misses were a race in the screens-designer test (the block edit went out before the page had reloaded the title edit), which now waits for the reload (4/4 since). Selector updates: `admin.test.mjs` (brand in `.sidebar`), `look.test.mjs` (that wait).
- QA's own suites: `qa-ui` **14/14**; the other QA files **117 tests: 108 pass, 8 todo** (QA's open bugs BUG-QA21-1..7 and the blank instance name), **1 fail**: QA's uncommitted `qa-admin-versions.test.mjs` still expects database migration 5 (it is 7 since the dashboard work). Two QA tests caught real regressions during the redesign (the "Admin" label hidden on phones, and a 600-character title that did not wrap in the survey header); both fixed.
- Real screenshots: `npm run screenshots:themes` → `docs/screenshots/ui-*-{light,dark}.png` (16 pages in both modes, the respondent page on a phone and in dark mode, the phone menu, sign-in in both modes); `npm run screenshots` re-took every `web-*.png` in the new design.

**QA chunk 23 (web app design):**
1. Light, dark and "same as device" on every page (switch with the sun/moon button; reload keeps it; change the OS mode while on "same as device"); nothing unreadable (text, pills, disabled controls, code, charts, diff tags, the dashboard layout editor, the media checkerboard).
2. Contrast: body text, muted text, status pills, links, button text on the accent, in both modes, and with a custom brand colour (Admin › General: try a light yellow and a dark navy).
3. Keyboard only: every page reachable from the sidebar; focus rings visible everywhere; quick search (Ctrl K, /, arrows, Enter, Esc); tabs, menus, drawers, dialogs, toasts (dismiss button).
4. Widths 1440, 1280, 1024 (icon rail), 768, 390 and 375 (menu drawer): nothing scrolls sideways, the drawer opens and closes after a click, breadcrumbs shorten, the creator switches to one column below about 1260 px.
5. Empty states (new install, a search with no match, a survey without responses, no campaigns/contacts/pictures) and loading skeletons (slow network in DevTools).
6. Toasts after Publish, Save draft, Open/Close and copying the respondent link; errors still show as an inline alert.
7. Respondent pages: the default look on phone and desktop, a survey with `mode: auto` on a dark device, a survey with its own fonts (headings must use them), built-in themes; the app's dark mode must never change a respondent page or a PDF/screenshot render.
8. Sinhala and Tamil names and texts in the shell (avatar initials, breadcrumbs, quick search) and on respondent pages with the serif headings.

## 1 Dec 2026: v0.2.0 (QA final pass fixed, released)

QA's final pass on `358dd24` said GO with 1 major and 7 minor bugs (report `wexmira-final-qa-pass-before-v0-2-0`). All fixed, each with a regression test:

1. **Major: stale layout editor overwrote an agent's change.** `SavedDashboard` keeps the survey revision the editor was opened on and `set_dashboard_layout` gets it as `expectedRevision`; a 409 becomes `LayoutConflict` and the editor shows the message with **Load the latest layout (drop my edits)** and **Overwrite with my layout**. Test: QA's BUG-QA-F2.
2. **Contrast (AA)**: `--faint` #646b7a light / #8a92a5 dark (4.7:1 or more on every surface), `--ok` #0c7a54 light. New `apps/web/tests/a11y.test.mjs` measures every visible text element on 10 pages in both modes over its real (composited) background; it reproduced all of QA's findings on the old colours.
3. **Survey tab bar clipped at 1366 px**: `.tabs.wrap` (wraps instead of hidden scrolling); `.table.scroll-sm` scrolls inside its card from 1080 px down (Users at 820 px). Tests in a11y.test.mjs at 1366, 1280, 820 and 390 px.
4. **Height over 200 rows**: `LAYOUT_MAX_SPAN` in the schema, `resizeLayoutItem` clamps, the editor's NumFields clamp (X/Y 1000) and show the clamped value. Tests: BUG-QA-F1 + layout.test.ts.
5. **Leaving with unsaved edits**: `useBlocker` in the editor; the app now uses `createBrowserRouter` with one catch-all route (App keeps its `<Routes>`). Test: BUG-QA-F3.
6. **Tabs container keyboard**: arrows/Home/End, roving tabindex, `aria-controls` + `tabpanel`. Test: BUG-QA-F4.
7. **Skip link**: "Skip to content" first Tab stop, focuses `main#main`.
8. **Raw piping in result titles**: schema `staticText` turns `{{kind.id}}` into `[id]` in summarize/analytics titles and option labels. Tests: stats.test.ts + a11y.test.mjs.

QA's `qa-layout-ui.test.mjs`, `qa-admin-versions.test.mjs` and `qa-admin-versions-ui.test.mjs` are committed, no todos left. All workspace versions 0.2.0; `CHANGELOG.md` added.

**Checked:** `npm test` 194 (193 pass, 1 skipped: engines need Docker); `npm run test:ui` 58/58; QA suites 141/141 (12 files); fresh-install check from a clean clone (see the release notes). Tag `v0.2.0`.

## 3 Dec 2026: GDPR (Dinuka: "GDPR compliant: consent, data subject rights, retention, erasure, export, audit, DPA support")

Built from Scout's research brief (23 MUST + 13 SHOULD items). Plain guide: [GDPR.md](GDPR.md); templates: [compliance/](compliance/README.md). Software can't make an organisation compliant; this is not legal advice.

- **Schema**: survey `privacy` block (notice, controllers, purposes with Art. 6 basis, consent items, collection: IP/user agent/timestamps/device storage, retention, audience, Art. 9 condition, receipts, DPIA status), question `dataClass`, `privacy.ts` (en/si/ta detector, `privacyProblems`, `redactResponse`, `noticeText`, `addAgeGate`, `dpiaScreening`), ResponseInput `consents`.
- **Database** (migration 8, all engines): consent records, subject requests, erasure ledger, keyed-hash suppressions, breaches, retention runs, export files, data flows, survey access; responses restricted/ip/user agent/receipt/subject hash/sealed answers; users personal-data access, privacy officer, TOTP; audit hash chain. `privacy.ts` (finder, copy, erasure, restriction, objection, rectification, consent withdrawal, ledger replay), `retention.ts` (rules, purge, backups), `compliance.ts` (breaches, flows, alerts, RoPA, DPIA, checklist, survey access), `totp.ts`.
- **MCP**: 47 tools (190 total); `personal` tools are audited on every call with the client name; `privacy` tools need an admin or privacy officer; agents see redacted personal data by default (`privacy.mcpPersonalData`).
- **API/web**: HTTPS required off this machine, HSTS, strict CSP on respondent pages, 2FA, personal-data permission, privacy officers, per-survey access, receipts (`/p/<receipt>`), notice page (`/p/notice/<survey>`), parental consent (`/pc/<token>`), Privacy tab, Privacy centre (`/privacy`).
- **Publishing**: surveys that collect personal data need a privacy notice (and more, see `privacy_check`); `privacy.publishCheck = warn` relaxes it.
- Tests: `npm test` 244 (243 pass, 1 skipped as before; new: schema 6, store 11, MCP 5, API 9), `npm run test:ui` 65 (new `privacy.test.mjs` 4).

QA chunk 24 (GDPR):
1. Privacy tab and `privacy_check`: every error and warning, publishing refused and allowed, en/si/ta keyword suggestions, explicit data classes.
2. Respondent page: notice, consent boxes (never pre-ticked, required ones block Start, server refuses without them), Privacy link, receipt page (view, JSON/CSV, withdraw, correction request, delete), no cookies, no third-party requests (CSP), `deviceStorage: false`.
3. Anonymous vs identified: stored rows (no IP/user agent/contact in anonymous mode), truncated IP, day timestamps, encryption at rest (`privacy.encryptAnswers`).
4. Requests: deadlines (31 Jan -> 28 Feb, complaints 30 days, extension), finder completeness (contacts, lists, responses by email answer, queue, links, consents, suppressions, audit, export files), copies, rectify, restrict (left out of exports/results/mail/agents), objection, withdraw, erase (check every table and the SQLite file), restore an older backup and confirm the person stays erased.
5. Retention: dry run vs run, legal holds, per-survey vs instance rules, anonymise vs delete, export files, mail bodies, IP clearing.
6. Roles: viewer redaction in UI/API/exports/PDF, per-user personal-data setting, privacy officer (privacy centre and privacy settings only), per-survey access lists, token personal-data level and survey scopes, MCP over HTTP with a non-admin token.
7. Security: 2FA setup, sign-in, recovery codes, enforcement for admins, reset by an admin; HTTPS refusal from another machine; audit chain (`npm run audit:verify`), alerts; `npm run secrets:rotate`.
8. Records: RoPA, DPIA draft, data flows and sub-processor register, breach register and letters, checklist; MCP versions of all of these.

## 3 Dec 2026: GDPR QA fixes (QA report on 835a4bb: 8 major, 8 minor)

All 16 fixed, each with a regression test (`packages/mcp/src/gdpr-qa.test.ts`, 12 tests) and QA's `bug(...)` checks in `qa-gdpr.test.mjs` now fail the run (BUGS_FAIL=0 only records them).

- M-1/M-2/M-3 anonymous mode: no keyed email hash (responses, consent records), contact-fed hidden values dropped, invitation answered mark = day only (12:00 UTC); M-4 links/queue/suppressions/audit log redacted and audited; M-5 erasure removes `export_subject_data` copies (content scan of survey-less export files); M-6 share links: `shareSafeData` (no free text, `privacy.minCellSize`); M-7 **editors redacted by default** (`roleAccess`: only admins full), `delete_response` is a privacy tool; M-8 empty-list placeholder `#wexmira-none#` (QA's store scenario passed on a temporary PostgreSQL 16 container).
- m-1 `emailOfficerAlerts` (hourly job + `security_alerts`, once a day per alert); m-2 officers may run `list_audit_log`; m-3 `response_summary` without restricted (+ `restricted`); m-4 RoPA controllers/DPO/authority; m-5 external `url()` in custom CSS refused in `edit()` while `privacy.allowExternalAssets` is off; m-6 `ToolError.status` 403; m-7 check warns about hidden fields on anonymous surveys; m-8 `consent_<item>` export columns.
- Tests: server start in browser/QA tests goes through `apps/web/tests/server-start.mjs` (waits up to `WEXMIRA_TEST_START_MS`, default 90 s, drains stderr, retries once on a new port).

## 3 Dec 2026: v0.3.0 (GDPR, released)

QA's GDPR re-test on `be1463b`: GO, on condition that the privacy store paths run on a real PostgreSQL.

- **Engines**: `npm run test:engines` on PostgreSQL 16, MySQL 8.4, MariaDB 11.4, SQL Server 2022 and CockroachDB 24.3, one engine at a time: storage suite 17/17, GDPR privacy scenario (`apps/web/tests/qa-gdpr-store.test.mjs`, now part of `test:engines`) 4/4 and MCP end-to-end 11/11 on each. First PostgreSQL run failed: `testing.ts` `TABLES` lacked the migration 8 tables, so `dropAll` hit "cannot drop table users because other objects depend on it"; it is now derived from `BACKUP_TABLES` (+ sessions). The product's privacy queries themselves passed on every engine. Containers, volumes, network and the pulled images were removed afterwards (postgres:16 was there before and stays).
- **Flaky UI test** ("translations: add Sinhala", ~half the runs on a loaded machine): a real race. `SurveyDetail` sent `expectedRevision` from the last render, so a CSV import right after a translation save went out with the old revision and got a 409 ("Someone else changed this survey"). Edits now run through a queue and send the newest revision (`revision` ref, updated from each edit result and reload). 8/8 runs under load afterwards.
- Versions 0.3.0 (all workspaces, internal deps pinned exactly). Fresh-clone check, tag `v0.3.0`, GitHub release.

## Next: M2 (rest of the respondent runner)

Full WCAG 2.2 AA audit (contrast, skip link and dashboard tabs done in 0.2.0), file uploads (`upload_file`, using the Storage settings), Hono, choices from REST URLs, input masks, early quota exit in the runner; fillable AcroForm PDFs; then M4's SPSS syntax file and missing values.

## Work split for the QA agent (Sonnet 5.5)

Each chunk can be tested on its own through the MCP server (`npm run mcp`, tools such as `create_survey`, `validate_survey`, `simulate_response`, `export_responses`) or the packages directly. A QA report per chunk should list: what was tried, expected vs actual, and the JSON that reproduces a bug.

1. **Expressions and calculated values**: syntax, every function, empty-value rules, `{expr}` conditions, calculated variables, `setVariable` expr, validators, error messages for bad expressions.
2. **Conditional questions**: `requiredIf`, `enableIf` + `defaultValue` (forged answers must be ignored), option `showIf` / `enableIf`, carry-forward modes, `setAnswer` pre-fills, comment boxes.
3. **New question types**: answer checks for the 9 new leaf types through `simulate_response` (valid and invalid answers, required, min/max).
4. **Panels and dynamic panels**: adding, moving and duplicating questions inside them, scope errors, per-entry logic and expressions, min/max entries.
5. **Random order, quiz, timers**: same seed gives the same order, fixed options stay put, group jump rules, quiz scoring and pass mark, page and survey time-outs.
6. **SurveyJS import**: real SurveyJS JSON files (public examples), check warnings, then simulate the imported routing.
7. **Exports**: CSV / XLSX / SAV for every type (open in Excel and PSPP or pyreadstat), codes and labels match, Sinhala/Tamil text.
8. **MCP ergonomics**: every tool's error messages, `expectedRevision` conflicts, translations, `get_survey_format`, outlines.
9. **M0 regression**: publish, quotas, email queue with a fake transport, one-click unsubscribe, API responses.
10. **Databases**: see the 30 Nov entry above (`npm run test:engines`, MCP server on PostgreSQL and MySQL, text encoding, email case rules, two queue workers).
11. **Web UI**: see QA chunk 11 in the 1 Dec entry above.
12. **Email**: see QA chunk 12 in the 1 Dec email and collection entry above.
13. **Answer collection**: see QA chunk 13 in the same entry.
14. **Exports**: see QA chunk 14 in the 1 Dec exports entry above.
15. **Creator**: see QA chunk 15 in the 1 Dec SurveyJS-parity entry above.
16. **Logic, theme, translations**: QA chunk 16 there.
17. **Runner types and Dashboard**: QA chunk 17 there.
18. **PDF**: QA chunk 18 there.
19. **Versions**: QA chunk 19 in the admin dashboard and versioning entry above.
20. **Admin dashboard**: QA chunk 20 there.
21. **Look and design** (pictures, backgrounds, themes, welcome/end/closed pages, screenshots): QA chunk 21 in the survey look entry above.
22. **Dashboard layouts** (grid editor, containers, screen sizes, layout MCP tools, read-only links, dashboard PDF): QA chunk 22 in the dashboard layouts entry above.
23. **Web app design** (design system, light/dark mode, app shell, quick search, empty states, skeletons, toasts, responsive layouts, default survey look): QA chunk 23 in the web app redesign entry above.
24. **GDPR** (privacy tab and check, consent and receipts, anonymous mode, requests and erasure, retention and backups, roles and redaction, 2FA and transport, records): QA chunk 24 in the GDPR entry above.
