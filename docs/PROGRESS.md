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

## Next: M2 (respondent runner)

React runner (mobile, accessible, themes, en/si/ta UI strings) that uses the same engine in the browser, partial save and resume, embed code, Hono server, Streamable HTTP MCP at `/mcp` with API keys, file uploads, choices from REST URLs, input masks.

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
