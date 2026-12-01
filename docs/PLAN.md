# Wexmira: plan (v1, 30 Nov 2026)

**For:** Dinuka · **By:** Coder · **Status:** M0 scaffold and M1 format/engine done (30 Nov 2026); first web UI (users and roles, surveys, design editing, preview, responses, results) done 1 Dec 2026, pulled forward from M3/M5/M7 at Dinuka's request; email management, answer collection (respondent page, collection rules, personal links) and export options with web pages done 1 Dec 2026; Creator editing (M3), Dashboard analytics (M5), PDF generator (M6, without fillable forms) and en/si/ta runner strings pulled forward and done 1 Dec 2026 (see docs/PROGRESS.md); next is the rest of M2
**Name:** Wexmira (chosen by Dinuka, 30 Nov 2026; npm/GitHub names to be claimed by Dinuka (placeholders/npm-wexmira, see placeholders/CLAIM-NAMES.md); wexmira.com to be registered by Dinuka)
**Earlier research:** Scout, "Open-source survey platform: build, layer, or skip?" (29 Nov 2026, agent-os documents). Scout advised building only an agent layer on top of Formbricks. Dinuka decided to build our own survey builder anyway, narrowed to a *builder* (not a platform). This plan follows that decision and keeps the scope tight so it stays maintainable.

---

## 1. What we are building

A free, open-source **survey builder**: you design a survey, send it, collect the answers and get them out in the formats researchers use. Everything a person can do in the UI, an agent can do through **MCP**, from Claude Code, Google Antigravity, OpenAI Codex CLI (the "GPT CLI") or any other MCP client.

### In scope
1. **Survey design**: pages, welcome page, end pages (complete, screenout, quota full), 25+ question types, validation, piping, variables, hidden fields, multi-language, themes.
2. **Routing**: skip logic and branching (jump to page, end with an ending, set variable), display conditions on pages and questions, scoring. Creatable and editable through MCP, not just the UI.
3. **Quotas**: limits on completed responses per condition (cells), early checks after a screener page, quota-full end pages, live counts. Editable through MCP.
4. **Distribution through the user's own mail server**: Gmail, Google Workspace, Outlook, any SMTP, SES, SendGrid, Mailgun, Postmark, Resend, Brevo, Zoho. Contacts and lists with consent source, an email queue (rate limits, retries, pause/resume/cancel), reminders, unsubscribes (RFC 8058 one-click), bounce and complaint suppression.
5. **Answer collection**: hosted survey links, invite links with hidden fields, partial save and resume, server-side checking of every response against the logic.
6. **Exports**: CSV (UTF-8), Excel `.xlsx` (with variables and value-label sheets), SPSS `.sav` (own writer: variable labels, value labels, measure levels, long names, UTF-8). All three from one shared codebook, so the codes always match.
7. **SurveyJS feature parity** (free Form Library + paid Creator, Dashboard and PDF Generator) as **our own implementation** (section 4 and docs/CLEAN-ROOM.md).
8. **Light self-hosting**: one Node process + one SQLite file, or Docker. PostgreSQL, MySQL/MariaDB, SQL Server or CockroachDB for bigger installs.

### Out of scope (Dinuka, 29 Nov: "only a survey builder, not an entire platform")
Panels and panel management, CRM, incentives and payouts, ticketing, in-app/website intercept SDKs, workflow automation, multi-tenant SaaS billing, AI text analytics as a product. (Webhooks let people connect these themselves.)

---

## 2. Stack

| Layer | Choice | Why |
|---|---|---|
| Language | **TypeScript** everywhere, Node 22+ (24 LTS in 2027), npm workspaces | One language for engine, server, UI and MCP; the engine runs unchanged in the browser |
| Survey format | **Zod 4** types → generated **JSON Schema** (`packages/schema/survey.schema.json`) | One source of truth; agents get exact schemas in MCP tool inputs |
| Storage | **SQLite via `node:sqlite`** (no native build) by default; **PostgreSQL, MySQL, MariaDB, SQL Server, CockroachDB** through Kysely (done 30 Nov 2026, [DATABASES.md](DATABASES.md)) | Self-host is one file; a database server for teams |
| API | `node:http` now → **Hono** in M2 (auth, uploads, Streamable HTTP MCP) | Small, fast, runs on Node/Bun/edge |
| MCP | `@modelcontextprotocol/sdk` (low-level `Server`), **stdio** now, **Streamable HTTP** at `/mcp` with API keys in M2, OAuth 2.1 in M7 | Works in every MCP client |
| Web (runner, Creator, Dashboard) | **React 19 + Vite**, dnd-kit (drag and drop), CodeMirror 6 (JSON editor), CSS variables for themes | Common, well-supported, MIT |
| Charts / tables | **Apache ECharts** (Apache-2.0), **TanStack Table** (MIT) | Free, rich, no licence fees |
| Email | **nodemailer** (SMTP + OAuth2), provider HTTP APIs + webhooks in M4, **imapflow** for bounce mailboxes | Covers Gmail and any SMTP today |
| Excel | **exceljs** (MIT) | Mature xlsx writer |
| SPSS | **own `.sav` writer** from the public PSPP format description | No usable JS library exists; verified with pyreadstat |
| PDF | Print-optimised renderer → **headless Chromium** (static/filled PDFs, correct Sinhala/Tamil shaping) + **pdf-lib** (MIT) for fillable AcroForm PDFs | Chromium shapes complex scripts; pdf-lib makes fillable fields |
| Tests | `node:test` (no extra framework), Playwright for UI in M2+ | Zero-config, fast |
| Licence | **Apache-2.0** (all packages today; see decision D2) | Maximum adoption, patent grant |

---

## 3. Architecture

```
            Claude Code · Antigravity · Codex CLI · any MCP client
                               │ stdio (now) / Streamable HTTP /mcp (M2)
                               ▼
 ┌──────────────┐     ┌──────────────────────┐      ┌───────────────────────┐
 │ apps/web     │     │ packages/mcp         │      │ apps/api              │
 │ Creator      │     │ 92 tools, one per    │      │ public: survey JSON,  │
 │ Runner       │◄───►│ edit operation       │      │ responses, /u/ unsub  │
 │ Dashboard    │ HTTP└──────────┬───────────┘      │ admin: exports, CRUD  │
 └──────┬───────┘                │                  │ + mail worker         │
        │ same ops               ▼                  └──────────┬────────────┘
        │          ┌──────────────────────────────┐            │
        └─────────►│ packages/schema              │◄───────────┘
                   │ format · validate · engine   │  (pure, runs in browser + Node)
                   │ (branching, piping, quotas)  │
                   │ ops (named edit operations)  │
                   └──────────────┬───────────────┘
              ┌───────────────────┼─────────────────────┐
              ▼                   ▼                     ▼
      packages/db          packages/mail          packages/exports
      SQLite store         providers, templates,  codebook → CSV,
      versions, quotas,    queue worker, RFC 8058 XLSX, SAV
      queue, suppressions  unsubscribe            (PDF in M6)
```

**Key design rules**
1. **One engine, everywhere.** `packages/schema/src/engine.ts` decides page order, branching, quotas and answer checks. The browser uses it for a fast experience, the server replays every submitted response through it (respondents can't skip required questions or forge a path), and the MCP `simulate_response` tool uses it so agents can test every branch.
2. **One set of edit operations.** `packages/schema/src/ops.ts` (`addPage`, `addLogicRule`, `upsertQuota`, `renameId`...) is used by the MCP tools *and* (from M3) by the Creator UI. An agent and a person editing a survey do exactly the same thing, so there is no "MCP can't do that" gap.
3. **Drafts and versions.** Editing changes a draft (with a revision number for optimistic locking, so an agent and the UI can't overwrite each other). `publish` freezes a version; every response records the version it answered.
4. **Draft policy for agents.** An edit is saved when the shape is valid, even if references are temporarily broken (an agent may add a jump to a page it creates next). Every reply lists open problems with JSON paths; publishing is refused until they're fixed.
5. **Never email a suppressed address.** Checked when queuing *and* again just before sending; unsubscribing also drops queued mail.
6. **Credentials encrypted at rest** (AES-256-GCM, key from `WEXMIRA_SECRET`), never returned by any tool.

### Data model (SQLite, `packages/db/src/migrations.ts`)
`surveys` (draft JSON, revision, status) · `survey_versions` · `responses` (status partial/complete/screenout/quota_full, answers, hidden, variables, quotas, ending, contact, invite) · `quota_counts` · `contacts` (consent source and date) · `lists` / `list_members` · `suppressions` · `mail_accounts` (encrypted config, rate per minute, daily limit) · `campaigns` · `email_queue` (status, attempts, backoff, lock, token, sent/responded times) · `api_keys` · `audit_log`.

---

## 4. SurveyJS parity map (our own implementation)

Legend: ✅ done (M0 scaffold or M1) · M2–M7 = milestone

### Form Library (their free, MIT part)
| Feature | Ours |
|---|---|
| Pages, page titles/descriptions, page visibility | ✅ |
| Start page | ✅ `welcome` |
| Complete page, conditional complete pages, redirect on complete | ✅ `endings` (complete/screenout/quota_full, redirectUrl) |
| Text (input types), comment, radiogroup, checkbox, dropdown, rating, ranking, boolean, file, matrix (single), statement/html | ✅ open_text, single/multiple_choice, dropdown, rating, NPS, CSAT, CES, ranking, boolean, file_upload, matrix, statement |
| Tag box (multi-select dropdown), image picker, image, multiple text, slider/range, signature pad, expression (calculated) | ✅ M1 `tagbox`, `image_picker`, `image`, `multiple_text`, `slider` (range), `signature`, `expression` |
| Matrix dropdown (multi-column), dynamic matrix (add rows), panel, dynamic panel (repeating sections) | ✅ M1 `matrix_dropdown`, `matrix_dynamic`, `panel`, `dynamic_panel` (panels don't nest) |
| "Other", "None" (exclusive), select all, comment area | ✅ other + exclusive · M1 `selectAll`, `allowComment` |
| visibleIf | ✅ `showIf` |
| enableIf, requiredIf, choicesVisibleIf, choicesEnableIf | ✅ M1 `enableIf`, `requiredIf`, option `showIf` / `enableIf`, `defaultValue` |
| Expressions and functions (arithmetic, `age()`, `sum`, `iif`, date maths), calculated values | ✅ M1 own parser (expression.ts, 32 functions), `{expr}` conditions, calculated `variables[].expression` (simple conditions stay JSON) |
| Triggers (complete, setvalue, copyvalue, skip, runexpression) | ✅ logic actions jumpTo / end / setVariable (value, add, expr) / M1 `setAnswer` (copy or set a later answer) |
| Piping `{question}` | ✅ `{{q.id}}`, `{{var.id}}`, `{{hidden.id}}` |
| Carry-forward choices (choicesFromQuestion) | ✅ M1 `optionsFrom` (selected / unselected / all) |
| Choices from a REST URL | M2 |
| Validators: required, numeric range, text length, regex, email, answer count, expression | ✅ (M1 expression `validators`) |
| Input masks (phone, date, currency, pattern) | M2 |
| Randomise choices / rows / questions / pages, keep last option fixed | ✅ M1 seeded shuffles: options (`fixed` anchors), rows, `randomizeQuestions`, page `randomGroup`; server replays the respondent's seed |
| Quiz mode (correct answers, score), timers (per page/survey) | ✅ M1 `correctAnswer` + `points`, `{quiz.score}`, pass mark; `timeLimitSeconds` per page and survey |
| Import SurveyJS JSON | ✅ M1 `import_surveyjs_json` (reads their public format; warnings for anything unmapped) |
| Preview answers before completing, read-only/display mode | M2 |
| Multi-language surveys, translated UI strings | ✅ format · ✅ runner UI strings and messages in en, si, ta (1 Dec 2026) |
| Themes | ✅ format (preset, colours, font, radius, logo) · ✅ runner incl. light/dark/minimal presets |
| Partial results, resume later | ✅ API and respondent page (page-by-page saves, resume on the device) |
| Progress bar, question numbers, back button | ✅ settings · M2 runner |
| Accessibility (WCAG 2.2 AA), mobile | M2 |
| Quotas (not in SurveyJS) | ✅ ours |

### Survey Creator (their paid designer)
| Feature | Ours |
|---|---|
| Drag-and-drop designer, toolbox, inline editing, question type converter | ✅ 1 Dec 2026 (all 25 types, `convert_question`) |
| Property grid | ✅ 1 Dec 2026 (generated from the JSON Schema: every field of every type) |
| JSON editor with schema validation | ✅ 1 Dec 2026 (textarea with line numbers + `validate_survey`; CodeMirror later) |
| Logic tab (visual rules) | ✅ 1 Dec 2026 (condition builder, if/then rules, quotas; same JSON as MCP) |
| Translations tab (side-by-side, import/export CSV) | ✅ 1 Dec 2026 |
| Theme editor | ✅ 1 Dec 2026 (presets, fields, live preview) |
| Preview / test survey | ✅ Preview tab (+ `simulate_response`); paths view M3 |
| Undo/redo | ✅ 1 Dec 2026 (session history of whole drafts) |
| Embed code | ✅ `get_share_links` / Collect tab (iframe) |
| Everything above through MCP | ✅ 92 tools today, grows with each milestone |

### Dashboard (their paid analytics)
| Feature | Ours |
|---|---|
| Auto chart per question (bar, pie, doughnut, histogram, gauge, word cloud, text table, matrix charts) | ✅ 1 Dec 2026 (own SVG charts) |
| Cross-filtering (click a bar to filter all charts) | ✅ 1 Dec 2026 (filters are survey conditions) |
| NPS / CSAT / CES visualisers | ✅ 1 Dec 2026 (gauges, 95% intervals) |
| Table view with column show/hide, sort, filter, export CSV/XLSX/PDF | ✅ Responses tab + exports; PDF report ✅ |
| Cross-tabs (not core in SurveyJS) | ✅ 1 Dec 2026 (column letters, chi-square) |
| Saved dashboard layouts | ✅ 1 Dec 2026 (`metadata.dashboards`) |
| MCP analysis tools (summaries, cross-tabs, NPS by segment) | ✅ 1 Dec 2026 (7 tools) |

### PDF Generator (their paid PDF)
| Feature | Ours |
|---|---|
| Blank survey to PDF (paper questionnaire) | ✅ 1 Dec 2026 (codes, routing notes, si/ta shaped) |
| Filled PDF of one response | ✅ 1 Dec 2026 |
| Fillable (editable) PDF form | M6 (pdf-lib AcroForm; Latin scripts first, Sinhala/Tamil static only until shaping is solved) |
| Header/footer, logo, page size, fonts | ✅ 1 Dec 2026 (A4/Letter, landscape, page numbers) |
| `export_pdf` MCP tool | ✅ 1 Dec 2026 (+ results report) |

---

## 5. MCP tools

The current list (92 tools) is generated from code in **docs/MCP-TOOLS.md** (`npm run docs:tools`). Summary:

- **Survey design (27):** import_surveyjs_json, duplicate_page, duplicate_question, set_randomization, get_translations, set_translation, plus list_surveys, get_survey, get_survey_format, create_survey (title or full JSON), replace_survey, validate_survey, update_survey_settings, set_welcome_page, add_page, update_page, remove_page, move_page, add_question, update_question, remove_question, move_question, rename_id (updates every reference), set_ending (complete / screenout / quota-full pages), remove_ending, set_variable, set_hidden_field.
- **Routing and quotas (10):** list_logic, add_logic_rule, update_logic_rule, move_logic_rule, remove_logic_rule, set_display_condition, list_quotas (with live progress), set_quota, remove_quota, simulate_response.
- **Publish, responses, exports (7):** publish_survey, set_survey_status, list_versions, response_summary, list_responses, delete_response, export_responses (csv / xlsx / sav).
- **Email (14):** list_mail_providers, add_mail_account, list_mail_accounts, test_mail_account, import_contacts, create_campaign, preview_campaign_email, send_campaign (needs `confirm: true`), process_email_queue, email_queue_status, control_campaign (pause/resume/cancel), send_reminders, list_suppressions, suppress_email.

- **Collection (5, 1 Dec 2026):** get_share_links (link, hidden fields, language, embed code, status), set_collection_settings, create_personal_links, list_personal_links, delete_personal_links.
- **Email management (15, 1 Dec 2026):** update_mail_account, remove_mail_account, list_contact_lists, list_contacts, rename_contact_list, remove_from_list, delete_contact_list, delete_contact, list_campaigns, get_campaign, update_campaign, delete_campaign, retry_failed_emails, cancel_email, unsuppress_email.
- **Exports (2 more, 1 Dec 2026):** get_codebook, preview_export; export_responses filters by status, dates, questions, language and metadata.

- **Creator, analytics, PDF (9, 1 Dec 2026):** convert_question; analyze_question, crosstab, nps_by_segment, open_text_table, list_dashboards, save_dashboard, delete_dashboard; export_pdf.

**Planned:** M2 `upload_file`; M4 `check_sending_domain` (SPF/DKIM/DMARC), `schedule_campaign`, `connect_gmail_oauth`; M6 fillable PDF forms.

**Safety rules for agents:** tools carry `readOnlyHint` / `destructiveHint`; sending needs `confirm: true` after showing the preview; credentials are write-only; every write goes to the audit log.

---

## 6. Email design

- **Accounts are the user's own.** Presets fill host/port; Gmail needs an app password or OAuth2 (personal Gmail ~500 recipients/day, Workspace ~2,000/day), so each account has `ratePerMinute` and `dailyLimit`.
- **Queue:** one row per email; the worker claims due rows with a lock (safe with several workers), respects limits, retries with backoff (1, 4, 16, 64 min) on temporary errors, marks 5xx as permanent, and suppresses addresses after a 550 bounce.
- **Compliance:** every email has an unsubscribe link (added automatically if the template forgot it), `List-Unsubscribe` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers (Gmail/Yahoo bulk-sender rules), contacts record their consent source, suppressions are global. M4 adds a sending-domain check (SPF/DKIM/DMARC) and a footer with the sender's postal address (CAN-SPAM). Sri Lanka PDPA core parts start 1 Jan 2027 and GDPR applies to EU respondents: deletion (`delete_response`) and export are built in. *Not legal advice.*
- **Tracking:** responded is tracked through the invite token. Open/click tracking is off by default (privacy) and opt-in in M4.

---

## 7. Milestones

Pace assumption: Dinuka part-time (1–2 h a day) with Claude Code doing most of the build, around the comics channel launch (week of 4 Jan 2027) and Bench & Flow's 8 + 2 schedule. Dates are targets, not promises.

| # | When | Deliverable | Done when |
|---|---|---|---|
| **M0** | **30 Nov 2026 ✅** | Scaffold: format v1, engine (branching, piping, quotas with early checks), edit ops, SQLite store, email queue + worker + one-click unsubscribe, CSV/XLSX/SAV exports, 52-tool MCP server (stdio), HTTP API | `npm test` green (17 tests, incl. a real stdio MCP session); .sav verified with pyreadstat |
| **M1** | **30 Nov 2026 ✅** (planned 1–20 Dec) | Format complete: remaining question types, panels and dynamic panels, expressions and calculated values, enableIf/requiredIf, carry-forward, randomisation, quiz/timers, SurveyJS JSON import | Every Form Library feature in section 4 has a format field, engine support, a test and an MCP tool |
| **M2** | 21 Dec – 17 Jan | Respondent runner (React): mobile, accessible, themes, multi-language (en/si/ta), partial save/resume, embed; Hono; Streamable HTTP MCP with API keys; file uploads | A real survey can be emailed, answered on a phone and exported |
| **M3** | 18 Jan – 21 Feb | Creator UI (builds on the 1 Dec web UI): drag and drop, property panel, logic and quota editors, translations, theme editor, preview/test, JSON editor, undo/redo | Anything built in the UI round-trips through MCP and back |
| **M4** | 22 Feb – 14 Mar | Distribution complete: campaign UI, scheduling, automatic reminders, bounce/complaint handling (IMAP + provider webhooks), Gmail OAuth, domain check. Exports complete: long strings and compression in SAV, missing values, SPSS syntax file | A 1,000-contact Gmail/SES campaign runs end to end with reminders |
| **M5** | 15 Mar – 18 Apr | Dashboard: charts per question, cross-filters, NPS/CSAT/CES with CIs, cross-tabs with significance, text table, saved views; MCP analysis tools | A CX wave report can be produced from MCP alone |
| **M6** | 19 Apr – 9 May | PDF generator: blank, filled, fillable | Paper version of the example survey prints correctly in English and Sinhala |
| **M7** | 10 May – 6 Jun | v1.0: users and roles (light; local users and roles done 1 Dec 2026), Docker image, backups, OAuth for MCP, security review, WCAG audit, docs site; publish to npm and the MCP Registry | Public release |

---

## 8. Risks

1. **Scope.** SurveyJS took a funded team years. Mitigation: the format and engine come first (M1) and everything else is a view on them; the Dashboard and PDF are late milestones that can slip without hurting the core.
2. **Maintenance load** (Scout's main warning): self-hosters file issues about SMTP, Docker and upgrades. Mitigation: single-process default, migrations from day one, clear docs, and "help wanted" labels instead of promising support.
3. **Email deliverability and abuse.** Users send from their own accounts, so we're not a sending service, but bad lists still get Gmail accounts blocked. Mitigation: rate and daily limits on by default, consent source required on import, domain check in M4.
4. **Clean-room risk.** Mitigation: docs/CLEAN-ROOM.md (no SurveyJS commercial code, docs-only reference for behaviour, our own JSON format and code).
5. **Complex scripts in PDFs** (Sinhala/Tamil shaping). Mitigation: Chromium-based PDFs for static output.
6. **Time** against the comics launch and B&F. Mitigation: milestones are independent; M2's runner is the first point where real users can use it.

---

## 9. Decisions needed from Dinuka

| # | Question | Recommendation |
|---|---|---|
| D1 | ~~Product name~~ **Decided 30 Nov 2026: Wexmira** | Done |
| D2 | Licence: Apache-2.0 everywhere (current), or AGPL-3.0 for the apps (web/api) and Apache-2.0 for the packages | Apache-2.0 everywhere if the goal is "free and widely used"; AGPL for the apps if you want to stop others selling a closed hosted copy |
| D3 | "qex" export: is it Excel (.xlsx)? | Built as .xlsx; tell me if it's a different format |
| D4 | Public GitHub repo now or after M2 | After M2, when there is something people can try |
| D5 | Hosted demo instance? | Only a demo with sending disabled; no hosted service (keeps it a builder, not a platform) |

---

## 10. What exists now (M0 + M1 + first web UI)

```
Wexmira/
  docs/PLAN.md · docs/MCP-TOOLS.md (generated) · docs/CLEAN-ROOM.md
  examples/mcp/ (Claude Code, Antigravity, Codex CLI configs)
  packages/schema   format v1 (Zod → survey.schema.json), validate, engine, ops, expressions, quiz, seeded random,
                    SurveyJS importer, example cx-nps.json
  packages/db       SQLite store: surveys/versions, responses, quotas, contacts, lists, suppressions, mail accounts, campaigns, queue, audit
  packages/exports  codebook → CSV, XLSX, SAV; analytics (intervals, cross-tabs, NPS by segment)
  packages/mail     provider presets, templates (merge tags), queue worker, RFC 8058 headers
  packages/pdf      print HTML (questionnaire, response, results) → PDF with the installed Chrome/Edge
  packages/mcp      MCP server (stdio), 92 tools
  apps/api          HTTP API (public responses, unsubscribe, exports, sign-in, users, /api/tools = MCP tool handlers) + mail worker
  apps/web          web UI: surveys, Creator (toolbox, properties, logic builder, theme, translations, JSON, undo), preview,
                    respondent page, collect, email, responses, results, dashboard, export, users
  scripts/          tool-docs.mjs, sample-exports.mjs
```
