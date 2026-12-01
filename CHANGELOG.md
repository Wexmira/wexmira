# Changelog

All notable changes to Wexmira. Versions follow [semver](https://semver.org); before 1.0 a minor version may change the survey format or the MCP tools.

## Unreleased

### Fixed
- **Ranking**: a "top N" ranking could never be answered: the respondent page always sent every item, so the engine kept saying "Rank 3 options", and there was no drag and drop. The respondent page now has drag and drop (mouse, touch on the grip, arrow keys) with numbered positions, move up/down buttons, and for top N a pool of items, empty numbered slots and an Unrank button. The instruction ("Put all 5 items in order", "Pick and rank your top 3", "Pick and rank 2 to 4 items") and the check follow the question's setting.
- Multi-select questions (checkboxes, tag box, multi image picker) now say "Choose up to N" / "Choose 2 to 4" from `minSelect`/`maxSelect` and stop at the maximum instead of failing on submit. Slider range boxes honour `step`. The paper questionnaire uses the same texts.

### Added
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
