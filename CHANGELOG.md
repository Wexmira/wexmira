# Changelog

All notable changes to Wexmira. Versions follow [semver](https://semver.org); before 1.0 a minor version may change the survey format or the MCP tools.

## 0.3.0 (3 Dec 2026)

GDPR release. QA gave it a GO on `be1463b`; the privacy store paths have since run on real PostgreSQL, MySQL, MariaDB, SQL Server and CockroachDB (see below).

### Fixed
- **Server engines**: the test helpers that empty and drop a test database didn't know the GDPR tables of migration 8, so on PostgreSQL every engine test stopped at "cannot drop table users because other objects depend on it". `npm run test:engines` now also runs the GDPR privacy scenario (finder, restriction, consent withdrawal, erasure with and without a contact, retention, ledger replay) on every engine.
- **Web**: two quick edits on a survey (for example a translation followed at once by a CSV import) could send the old revision and show "Someone else changed this survey". Edits on a survey page now run one after another and always send the newest revision. This also fixes the flaky Sinhala translations UI test.
- **GDPR (QA report of 3 Dec 2026)**: anonymous surveys no longer keep a keyed email hash (responses and consent records), drop hidden-field values filled from the invited contact, and mark the invitation answered with the day only, so an anonymous answer can't be found by email or joined to its invitation; tools that list people (personal links, email queue, suppressions, audit log) are redacted and audited for callers without personal-data access; erasure also deletes the person's own `export_subject_data` copies; read-only dashboard links hide free text and anything based on fewer than `privacy.minCellSize` responses; **editors now get redacted personal data by default** (only admins see it; an admin can give an editor full access) and `delete_response` needs an admin or privacy officer; no NUL character is bound as an SQL parameter any more (PostgreSQL refused it). Also: `response_summary` leaves restricted responses out (`restricted` count), the record of processing names the surveys' controllers, DPOs and the supervisory authority, custom CSS loading from other servers is refused while `privacy.allowExternalAssets` is off, per-survey access refusals are HTTP 403, `privacy_check` warns about hidden fields on anonymous surveys, exports have `consent_<item>` columns, privacy officers can read the audit log, and alerts are emailed to `privacy.officerEmail`.
- **Ranking**: a "top N" ranking could never be answered: the respondent page always sent every item, so the engine kept saying "Rank 3 options", and there was no drag and drop. The respondent page now has drag and drop (mouse, touch on the grip, arrow keys) with numbered positions, move up/down buttons, and for top N a pool of items, empty numbered slots and an Unrank button. The instruction ("Put all 5 items in order", "Pick and rank your top 3", "Pick and rank 2 to 4 items") and the check follow the question's setting.
- Multi-select questions (checkboxes, tag box, multi image picker) now say "Choose up to N" / "Choose 2 to 4" from `minSelect`/`maxSelect` and stop at the maximum instead of failing on submit. Slider range boxes honour `step`. The paper questionnaire uses the same texts.

### Added
- **GDPR** (see [docs/GDPR.md](docs/GDPR.md); built for compliance, not a guarantee, not legal advice): per-survey privacy notice, purposes with lawful basis, granular consent checkboxes with append-only consent records (notice version + SHA-256 of the text), data classes per question with an en/si/ta sensitive-topic detector, strict anonymous mode by default, opt-in truncated IP and user agent, day-level timestamps, publish-time privacy check (publishing refused on errors, `privacy.publishCheck`), privacy receipts for respondents (view, download, correct, withdraw, delete), age gate and parental consent, retention rules with a daily purge, dry run and legal holds, encrypted rotated backups with a manifest, an erasure ledger replayed after restores and at start, SQLite secure delete + VACUUM, requests register with one-month deadlines, finder/copy/rectify/restrict/object/withdraw/erase, breach register with the 72-hour clock and letter drafts, data flows and sub-processor register, generated Art. 30 record and DPIA drafts, compliance checklist and security alerts, a privacy centre for admins and privacy officers, a Privacy tab on every survey. **47 MCP tools (190 in total)**; agents get redacted personal data by default and every personal read is audited.
- **Security**: HTTPS required off this machine (`WEXMIRA_ALLOW_HTTP`, `WEXMIRA_TRUST_PROXY`), HSTS, strict CSP and no cookies on respondent pages, TLS required to SMTP, two-factor sign-in (TOTP + recovery codes, enforceable for admins), personal-data permission per user and token, per-survey access lists and token survey scopes, encryption of special or personal answers at rest, `npm run secrets:rotate`, hash-chained audit log of changes and reads (`npm run audit:verify`).
- Email: campaign kind (research, transactional, marketing; marketing only to contacts with consent or a soft opt-in), contact lawful basis, a privacy-notice link in every invitation, reminder cap (`email.maxReminders`).
- Exports: leave out personal questions, pseudonymised response ids; downloads and MCP export files are audited and expire (`privacy.exportsHours`).
- Database migration 8. Templates in [docs/compliance/](docs/compliance/README.md).

- Ranking settings `rankMode` (`all` default, or `top`), `rankTop` (N) and `rankMin` (fewest); editor control "Rank all items / the top N" with N and "at least"; MCP tool `set_ranking` (**143 tools**). SurveyJS select-to-rank with `maxSelectedChoices` imports as top N.
- Results, `analyze_question` and the PDF report show a ranking table (score, mean rank, how many ranked each item, counts per position). Exports label top-N rank columns ("top 3, empty = not ranked").

## 0.2.0 (1 Dec 2026)

### Added
- **Admin dashboard**: settings for everything (instance, branding, time zone, email, security, storage, exports, languages), database page with backup, restore and copying to another engine (`npm run db:copy`), email queue, API keys and MCP tokens with roles, audit log, system health. MCP over HTTP at `/mcp` with role-filtered tools.
- **Drafts and published versions**: Save draft with a note, publish v1, v2, v3 …, compare versions, switch the live version back, restore an old version into the draft, unpublish.
- **Survey look for agents and people**: media library (pictures stored in the database, SVG checks), backgrounds, full themes (light/dark/auto, header, footer, buttons, progress bar, scoped custom CSS), welcome, end and closed pages with content blocks, 7 built-in themes, `preview_survey_screenshot`.
- **Customisable dashboards**: widgets (chart, NPS, KPI, table, cross-tab, NPS by segment, text, image) and containers (section, card, row, column, tabs, 3 levels deep) on a grid with chosen widths and heights, own places for tablet and phone, a drag-and-drop layout editor, read-only share links, PDFs and screenshots. 16 MCP layout tools.
- **Redesigned web app**: design system with light (default) and dark mode, Home page, sidebar with quick search, toasts, skeletons and empty states, full-width fluid layout.
- MCP server: **142 tools** (92 in 0.1.0-rc.1).

### Fixed (QA final pass before 0.2.0)
- Saving from an open layout editor could silently overwrite a widget an agent had just added over MCP. The editor now sends the revision it was opened on and offers "Load the latest layout" or "Overwrite with my layout" on a conflict.
- Muted text and green status text were under WCAG AA contrast (3.1:1 and 3.9:1). New `--faint` and `--ok` colours reach 4.7:1 or more in light and dark mode.
- A survey's tab bar hid "Export" at 1366 px and below; it now wraps. The Users table no longer widens the page on tablets.
- Typing a height over 200 rows made Save layout fail with a schema error; heights are capped where they are typed.
- Leaving the layout editor with unsaved changes now asks first.
- Dashboard tabs containers work with the arrow keys, Home and End (WAI-ARIA tabs).
- "Skip to content" link added as the first Tab stop.
- Results and dashboards showed raw piping such as `{{hidden.segment}}` in titles; they now show `[segment]`.
- Earlier QA rounds since 0.1.0-rc.1: survey look (BUG-QA21-1..8), admin and versions, and the blank instance name.

### Tests
`npm test` 194 (193 pass, 1 skipped: the server-engine suite needs Docker); `npm run test:ui` 58 (new `a11y.test.mjs`); QA's suites 141, all passing with no open todos.

## 0.1.0-rc.1 (1 Dec 2026)

First release candidate: survey format and engine, Creator web UI, logic and quotas, translations, email through your own mail server, answer collection, CSV / Excel / SPSS .sav exports, PDFs, 6 database engines and an MCP server with 92 tools. See [docs/PROGRESS.md](docs/PROGRESS.md).
