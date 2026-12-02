# Wexmira

Free, open-source survey builder that coding agents can drive. Design surveys (pages, welcome and end pages, quota-full pages, 25 question and block types incl. panels and repeating dynamic panels), add skip logic, branching and quotas, send invitations through **your own** mail server (Gmail or any SMTP), collect answers and export them to **CSV, Excel and SPSS .sav**. Data lives in **SQLite** (default, one file) or **PostgreSQL, MySQL, MariaDB, SQL Server or CockroachDB**. Everything works through **MCP**, from Claude Code, Google Antigravity, OpenAI Codex CLI or any MCP client, and through a **web UI** that calls the very same operations.

> Status (3 Dec 2026): **v0.3.0**, adds **GDPR features** (privacy notices and consent, strict anonymous mode, data subject requests with erasure and a ledger, retention, audit chain, 2FA, privacy centre; see [docs/GDPR.md](docs/GDPR.md), tested on all 6 database engines). Survey format and engine, web UI (Home, Creator, logic and quotas, theme and screens, translations, preview, versions, responses, results, customisable dashboards, users and roles) in a light/dark design system, an **admin dashboard** (settings for everything, database with backup/restore and engine switching, email queue, API keys and MCP tokens, audit log, system health), **drafts and published versions** (publish v1, v2, v3 with notes, compare, switch the live version back, restore into the draft, unpublish), **survey look by agents** (media library, backgrounds, themes, welcome/end/closed pages, screenshots), **dashboard layouts** (widgets and containers on a grid, tablet/phone sizes, share links, PDFs), email (own mail server, queue, unsubscribes), answer collection, exports (CSV, Excel, SPSS .sav), PDF generation, 6 database engines and an MCP server with 190 tools over stdio or HTTP. Still to come: file uploads, fillable PDFs, a full WCAG 2.2 audit. See [CHANGELOG.md](CHANGELOG.md), [docs/PLAN.md](docs/PLAN.md) and [docs/PROGRESS.md](docs/PROGRESS.md).

## Screenshots

![Three showcase surveys with their own themes: Quillstack Product Pulse, Fernhollow Team Pulse and Kaleido Summit feedback](docs/screenshots/readme/hero-showcase.png)

Three showcase surveys, each designed end to end by an AI agent using only Wexmira's MCP tools: its own theme, original illustrations and backgrounds, designed welcome, thank-you, screen-out, quota-full and closed pages, skip logic, a quota and a mix of question types. **Quillstack Product Pulse** (tech product NPS, CSAT and effort), **Fernhollow Team Pulse** (employee engagement) and **Kaleido Summit** (conference feedback). The brands are made up for the demo.

| | |
|---|---|
| ![Question pages on a phone](docs/screenshots/readme/surveys-mobile.png) **On a phone:** question pages of the three surveys and a welcome page at 390 px. | ![A question page, a thank-you page, a quota-full page and a closed page](docs/screenshots/readme/survey-screens.png) **Designed screens:** a question page, a thank-you page, a quota-full page and a closed page with a countdown. |
| ![Home page](docs/screenshots/readme/app-home.png) **Home:** key numbers, recent surveys, responses over time, quick actions. | ![Survey editor](docs/screenshots/readme/app-editor.png) **Editor:** question toolbox, pages and questions, properties; undo, save draft, publish. |
| ![Theme designer](docs/screenshots/readme/app-theme.png) **Theme designer:** built-in and saved themes, colours, fonts, header, custom CSS, live preview. | ![Results dashboard with a custom layout](docs/screenshots/readme/app-dashboard.png) **Dashboard:** a custom layout of KPI cards, an NPS gauge, NPS by plan, charts in a card, a cross-tab in tabs. |
| ![Version history](docs/screenshots/readme/app-versions.png) **Versions:** every published version with its note and responses; make one live again or restore it into the draft. | ![Admin settings](docs/screenshots/readme/app-admin.png) **Admin:** settings for the instance, database, email, users, API keys and MCP tokens, security, storage and more. |

More screenshots (dark mode, every admin page, terminals, earlier versions) are [further down](#more-screenshots).

## Quick start

Needs **Node 22.12 or newer** (Node 24 LTS is fine; 22.9 to 22.11 also work, the web build only prints a Vite warning) and git. Chrome or Edge is used for PDFs and the browser tests, if installed.

```sh
git clone https://github.com/Wexmira/wexmira && cd wexmira
npm install
npm start                # one command: builds everything, starts the web UI + API on http://localhost:8787
```

Open http://localhost:8787: the first visit creates the **admin** account. Data goes to the SQLite file `./wexmira.db` unless you choose another database (below).

```sh
npm test                 # builds and runs all tests (incl. a real stdio MCP session)
npm run test:ui          # browser tests of the web UI (uses your installed Chrome or Edge)
npm run mcp              # the MCP server on stdio (normally your agent starts it, see below)
```

### Settings (`.env`)

Copy `.env.example` to `.env`; `npm start`, `npm run dev:api` and `npm run mcp` read it. The most used settings:

| Variable | Meaning |
|---|---|
| `PORT` | Web UI + API port (8787) |
| `WEXMIRA_DB_URL` | Database (default `sqlite:./wexmira.db`), see [Databases](#databases) |
| `WEXMIRA_SECRET` | 16+ character key that encrypts stored mail passwords; email stays off without it. Use the same value for the API and the MCP server |
| `WEXMIRA_BASE_URL` | Public URL put in survey and unsubscribe links (default `http://localhost:<PORT>`) |
| `WEXMIRA_API_KEY` | Key for scripts calling the API (admin). Keys with a smaller role: Admin › API keys & MCP |

Everything else (instance name and branding, time zone, email limits, password rules, session length, upload and export folders, theme of new surveys, languages, date format) is set in the web app under **Admin**, stored in the database. A setting can also be fixed by an environment variable (`WEXMIRA_BASE_URL`, `WEXMIRA_EXPORT_DIR`, `WEXMIRA_UPLOAD_DIR`, or `WEXMIRA_SETTING_<GROUP>_<NAME>`, e.g. `WEXMIRA_SETTING_SECURITY_SESSION_HOURS=12`); the admin page then shows it read-only. Secret settings are write-only.

### Connect your agent (MCP)

Build once (`npm install && npm run build`; `npm start` also builds), then point your agent at `packages/mcp/dist/index.js`. Use the **same database and secret** as the web UI so both see the same surveys. Replace `/path/to/wexmira` with the absolute path of your clone (on Windows `C:/Users/you/wexmira` works).

**Claude Code**

```sh
claude mcp add wexmira -s user \
  -e WEXMIRA_DB=/path/to/wexmira/wexmira.db \
  -e WEXMIRA_SECRET=change-me-to-a-long-random-string \
  -e WEXMIRA_BASE_URL=http://localhost:8787 \
  -- node --experimental-sqlite --no-warnings /path/to/wexmira/packages/mcp/dist/index.js
```

**Google Antigravity**: Agent panel → "…" → MCP Servers → Manage MCP Servers → View raw config, and add:

```json
{
  "mcpServers": {
    "wexmira": {
      "command": "node",
      "args": ["--experimental-sqlite", "--no-warnings", "/path/to/wexmira/packages/mcp/dist/index.js"],
      "env": {
        "WEXMIRA_DB": "/path/to/wexmira/wexmira.db",
        "WEXMIRA_SECRET": "change-me-to-a-long-random-string",
        "WEXMIRA_BASE_URL": "http://localhost:8787"
      }
    }
  }
}
```

**OpenAI Codex CLI (GPT)**: add to `~/.codex/config.toml`:

```toml
[mcp_servers.wexmira]
command = "node"
args = ["--experimental-sqlite", "--no-warnings", "/path/to/wexmira/packages/mcp/dist/index.js"]

[mcp_servers.wexmira.env]
WEXMIRA_DB = "/path/to/wexmira/wexmira.db"
WEXMIRA_SECRET = "change-me-to-a-long-random-string"
WEXMIRA_BASE_URL = "http://localhost:8787"
```

For a database server, set `WEXMIRA_DB_URL` instead of `WEXMIRA_DB`.

**Over the network (MCP over HTTP):** when Wexmira runs on a server, create an **MCP token** in **Admin › API keys & MCP** (pick a role: viewer, editor or admin; the agent only sees the tools that role may use) and connect to `<base URL>/mcp`:

```sh
claude mcp add --transport http wexmira https://surveys.example.com/mcp --header "Authorization: Bearer wxm_..."
```

Other clients take `{"type": "http", "url": "https://surveys.example.com/mcp", "headers": {"Authorization": "Bearer wxm_..."}}`. The token is shown once; revoke it there any time.

More options (export folder, ready-made config files): [examples/mcp](examples/mcp/README.md). All tools: [docs/MCP-TOOLS.md](docs/MCP-TOOLS.md). Then ask the agent, for example: *"Create a CX survey with an NPS question, send detractors to a page asking what went wrong, add a quota of 200 buyers, simulate a detractor, then publish it."*

### Email setup

1. Set `WEXMIRA_SECRET` in `.env` (and in the MCP config) and restart `npm start`.
2. As admin, open **Email → Accounts → Add account** (or the MCP tool `add_mail_account`) and pick a provider: Gmail or Google Workspace (app password with 2-Step Verification, or OAuth2), Outlook / Microsoft 365, Amazon SES, SendGrid, Mailgun, Postmark, Resend, Brevo, Zoho, or **any SMTP server** (host, port, login). **Test login** checks it.
3. Import contacts (**Email → Contacts**), create a campaign for a published survey and send it. Mail goes through a queue with rate limits and retries; every invitation has a personal link and one-click unsubscribe (RFC 8058); unsubscribes are kept on the suppression list.

To try it without a real mailbox: `npm run mail:sink` starts a local test SMTP server on port 2525 that prints what it receives.

### Drafts and versions

Editing always changes the survey's **draft** (every edit is saved at once; **Save draft** marks a checkpoint with a note). Respondents keep getting the **live published version** until you **Publish**, which freezes the draft as a new immutable version (v1, v2, v3 ...) with a note, the date and who published it. The survey page shows "unpublished changes" when the draft differs from the live version. The **Versions** tab lists every version with its responses, **compares** any two (or a version and the draft: pages, questions, endings, quotas, settings, theme, field by field), **previews** any version, **makes an older version live again** (roll back), **restores** a version into the draft to edit it, and **unpublishes** the survey; every step is recorded in its history. Responses stay linked to the version they answered and can be filtered and exported by version. MCP: `save_draft`, `publish_survey`, `list_versions`, `get_version`, `compare_versions`, `restore_version` (target `live` or `draft`), `unpublish_survey`; REST: `/api/surveys/:id/versions`, `/compare`, `/draft`, `/publish`, `/versions/:v/restore`, `/unpublish`.

### Admin dashboard

**Admin** (admin role) has: an **overview** (surveys, responses per day, emails, contacts, users, most answered surveys, recent activity, system state); **General** (name, base URL, default language and time zone, brand colour, logo, support email); **Database** (engine, migrations, rows per table, test a connection to SQLite, PostgreSQL, MySQL, MariaDB, SQL Server or CockroachDB, copy all data to it to switch engines, JSON backup download and restore, see [docs/DATABASES.md](docs/DATABASES.md)); **Email** (the queue with filters, retry, cancel, failed list and "pause all sending", mail accounts with SMTP/Gmail settings and a test email, retries, default limits and sender, hard-bounce handling, one-click unsubscribe headers, a bounce webhook); **Users & roles**; **API keys & MCP tokens** (create with a role and expiry, shown once, last used, revoke); **Security** (password length and letters+digits, session lifetime, sign-in lock); **Storage & uploads**; **Exports**; **Themes** (look of new surveys); **Localisation** (languages, date format); the **audit log** (filters, details); **system health** (versions, uptime, database and migrations, queue sizes, memory, disk). The same is available to agents as `get_settings` / `update_settings` (no secrets), `admin_overview`, `system_health`, `list_audit_log`, `test_database_connection`, and as `/api/admin/*`.

### Look and design (pictures, backgrounds, themes, pages)

Agents and people design how a survey looks with the same tools:

- **Media library** (**Media** in the sidebar, `upload_image`, `list_media`, `get_media`, `update_media`, `delete_media`, `/api/media`): pictures from a local file (local MCP only), a URL (private and local network addresses refused unless an admin allows them) or base64. PNG, JPEG, GIF, WebP, AVIF and SVG; the type is checked from the bytes, SVGs with scripts, event handlers or outside links are refused, the size limit is **Admin › Settings › Storage** (default 5 MB). Pictures live in the database (backups and database copies include them) and are served publicly at `/media/<id>/<name>` with a sandboxing Content-Security-Policy. Deleting a picture that a draft or a published version still shows is refused unless forced.
- **Theme** tab (`update_survey_theme`, `apply_theme`, `create_theme`, `list_themes`, `update_theme`, `delete_theme`): colours (primary, page, text, card, muted, border, field, button text, error), **mode** light, dark or **auto** (follows the respondent's device) with separate dark-mode colours, fonts (plus Google/Bunny web fonts), font size, corner radius, spacing, card width and shadow, buttons (filled, outline, soft, pill, upper case, full width), progress bar (bar, steps, text; top or bottom), **background** (colour, gradient, picture with position, fit, blur, opacity, overlay), logo, header band, footer with links, and **custom CSS** in a sandbox (every rule scoped to the survey; `@import`, outside `url()`, `expression()`, `javascript:`, `position: fixed` and CSS escapes refused). 7 built-in themes; save your own and reuse them. **Design templates** (`save_design_template`, `apply_design_template`) carry the theme with the welcome, end and closed pages to other surveys.
- **Screens** tab (`design_welcome_page`, `design_end_page`, `design_closed_page`, `set_background`, `set_question_image`, `set_option_image`): welcome page (standard, centred or split layout), thank-you, screenout and **quota-full** end pages, and a **closed page** (shown when the survey is closed, past its close date or at its limit), each with a hero picture, rich **content blocks** (heading, text, image, button, divider, spacer, countdown to a date), link buttons, its own background, and for end pages a redirect with a "Taking you on in N s" countdown. Pages get their own backgrounds, questions a header picture (above, below, left, right), image-picker answers their pictures.
- **Check the result**: `preview_survey_screenshot` returns a PNG (an MCP image the agent can look at) of any screen: welcome, a page, an end page or the closed page, draft, live or any version, desktop or phone, light or dark, in any of the survey's languages; with `format: "html"` also the rendered page as one stand-alone HTML file. It renders the real respondent page in headless Chrome. REST: `/api/surveys/:id/preview.png` and `/preview.html`. `npm run look:demo` renders a designed sample survey this way.

Every look change is a **draft edit** like any other: respondents see it after **Publish**, `compare_versions` lists theme and page changes, and `restore_version` rolls them back.

### Web app design

The web app has its own design system (`apps/web/src/styles/`: `tokens.css` first, then base, shell, components, charts, survey look and responsive rules). One calm palette with a single indigo accent (the **Brand colour** in Admin › General replaces it; hover, soft and dark-mode shades are derived from it), **Inter** for the interface and **Fraunces** for display headings (both open-licence fonts bundled with the app, nothing loaded from outside), a type scale of 12 / 13 / 14 / 16 / 20 / 30 / 40 px, spacing on an 8 px grid, generous radii and very soft shadows: white surfaces on a soft grey, light by default. Icons are [Lucide](https://lucide.dev) (ISC licence).

- **Home** (`/`): a welcome with the date and a one-line status, key numbers (surveys, responses, completed with the completion rate, today), responses over the last 14 days, recent surveys with their response counts and completion bars, and quick actions (new survey, import JSON, email, media, connect an agent, settings).
- **App shell**: a white sidebar with a **New survey** button, Workspace (Home, Surveys, Email, Media) and Manage (Users, Admin) groups and icons (an icon rail on tablets, a slide-in menu on phones), a top bar with breadcrumbs, **quick search** (surveys and pages; `Ctrl K` or `/`), the light/dark switch and the signed-in user.
- **Full-width layout**: pages use the whole width beside the sidebar with an even 24 px side padding (20 px below 1180 px, 16 px on tablets, 12 px on phones) and 16 px gutters between cards and columns. Surveys, the editor, results, dashboards and the layout editor stretch to any screen; only reading-heavy text and forms keep a max width (settings forms 1100 px, account 560 px, respondent pages the survey's card width). Wide cross-tab tables scroll inside their card, and the surveys list drops the Revision and Published columns on tablets.
- **Light and dark mode**: the app opens in **light** mode; the sun/moon button steps through light, dark and "same as device", and the choice is kept in the browser. Respondent pages are not affected: they always use the survey's own theme.
- Cards, tables, forms, status pills, tabs, **empty states**, **loading skeletons**, **toasts** (publish, save draft, copied link), drawers and dialogs share the same tokens; charts use a matching palette; transitions are short and switch off with the system's "reduce motion"; every control shows a visible keyboard focus ring, a **Skip to content** link is the first Tab stop, and text keeps WCAG AA contrast in both modes (checked on every main page by `apps/web/tests/a11y.test.mjs`). A survey's 13 section tabs wrap onto a second line on narrower screens instead of hiding.
- **Default survey look** for respondents: soft serif headings, roomy answer tiles with a clear selected state, 44 px touch targets, a faint glow of the survey colour behind the card, and a matching dark palette for `mode: "auto"` / `"dark"`. Any theme (Theme tab or `update_survey_theme`) overrides it.

### Dashboards and layouts

Saved dashboards (**Dashboard** tab › View) are laid out on a grid that people and agents arrange the same way:

- **Layout editor** (**Edit layout**, editors and admins): drag a widget by its ⠿ grip to move it, drag its right or bottom edge or its corner to resize it; it snaps to whole grid columns and rows, and items in the way move down while you drag. Width and height can also be typed in (columns × rows), with **Full width**; arrows move the selected item, Shift+arrows resize, Delete removes, Ctrl+D duplicates; undo/redo; **Compact** closes gaps. Changes are saved with **Save layout**; leaving with unsaved changes asks first, and if an agent (or another user) changed the survey after the editor was opened, Save says so and lets you load the latest layout or overwrite it, instead of silently replacing the agent's change. Heights are capped at 200 rows.
- **Widgets**: chart (bar, column, pie, doughnut, histogram, gauge, stacked, word cloud, table), NPS gauge, **KPI card** (responses, completion rate, NPS, CSAT, CES, mean, answered, top answer), table (counts or text answers), cross-tab, NPS by segment, text (headings, bullets, bold) and image (from the media library). Clicking a bar, slice or word filters every widget.
- **Containers** group widgets and nest (up to three deep): **section** and **card** (their own grid), **row** (left to right), **column** (stacked) and **tabs** (one at a time). Each has a title, background colour, text colour, padding, inner column count and can be collapsible; widgets have the same colour and padding options.
- **Screen sizes**: desktop (12 columns by default), tablet (6) and phone (1). Without their own place, items flow in reading order on tablet and phone; in the editor's Tablet/Phone view you can give an item its own place or size, or hide it there. Grid options: columns, row height, gap, **full width** or **fixed width** (max width in px).
- **Stored with the dashboard**: the layout is part of the dashboard definition in the survey (`metadata.dashboards[].layout`), so it is in the draft, in every published version and in the survey JSON.
- **PDF and read-only links**: **PDF** downloads the dashboard drawn with its layout (headless Chrome, landscape A4). **Share** makes a read-only link (`/share/d/wxd_…`, label, optional expiry, view count, revoke) that shows the dashboard and its PDF without an account. Only a hash of the link is stored.
- **MCP** (`get_dashboard_layout` gives the definition plus a text picture of the grid; `add_widget`, `add_container`, `set_widget_size`, `move_widget`, `update_layout_item`, `duplicate_layout_item`, `remove_layout_item`, `set_layout_options`, `set_dashboard_layout`, `dashboard_data`, `preview_dashboard_screenshot` (a PNG at desktop, tablet or phone width), `export_dashboard_pdf`, `share_dashboard`, `list_dashboard_shares`, `revoke_dashboard_share`) and **REST** (`/api/surveys/:id/dashboards/:did/layout|data|pdf|preview.png|shares`, public `/api/share/dashboards/:token`). `npm run dashboard:demo` lays out a sample dashboard with these tools and renders it.

### Privacy and GDPR

Wexmira is **built for GDPR compliance**: safe defaults and tools for the duties, not a guarantee. Software alone can't make an organisation compliant and none of this is legal advice; read **[docs/GDPR.md](docs/GDPR.md)** and the templates in **[docs/compliance/](docs/compliance/README.md)** (data processing agreement, privacy policy, notices in en/si/ta, request and breach runbooks, retention guide, hardening, TOMs).

- **Per survey** (Privacy tab, or MCP `set_privacy_notice`, `set_consent_items`, `set_data_class`, `set_privacy_collection`, `set_retention_policy`, `privacy_check`): a privacy notice on the welcome page and behind a *Privacy* link on every page; granular, never pre-ticked consent checkboxes whose decisions are stored with the notice version and a SHA-256 of the exact text; a data class per question (personal, special, criminal) with a sensitive-topic detector in English, Sinhala and Tamil; anonymous collection by default (no contact, IP or user agent), opt-in truncated IP; retention rules; age gate and parental consent; DPIA screening. Publishing is **refused** while the privacy check has errors (e.g. personal data without a notice).
- **For respondents**: no cookies, no analytics and no third-party requests (strict content security policy, bundled fonts); a **privacy receipt** link at the end to see, download (JSON/CSV), correct, withdraw consent or delete their answers.
- **Privacy centre** (sidebar *Privacy*, for admins and privacy officers): a checklist of what is configured and missing, alerts, **requests from people** with the one-month deadline (find everything about a person, JSON/CSV/HTML copy, rectify, restrict, object, withdraw consent, erase with a cascade through answers, emails, links, contacts, audit details and cached exports, kept erased after backup restores by an erasure ledger), consent records, retention dry run and daily purge, **encrypted rotated backups**, the **breach register** with its 72-hour clock and letter drafts, **data flows** and the sub-processor register, the generated **Art. 30 record** and DPIA drafts.
- **Security**: HTTPS required off this machine, HSTS, TLS to mail servers, **two-factor sign-in** (enforceable for admins), a **personal-data permission** per user and token (viewers see redacted responses and exports), privacy officers, per-survey access, optional **encryption of answers at rest**, `npm run secrets:rotate`, and a **hash-chained audit log** of changes *and reads* of personal data (`npm run audit:verify`).
- **AI agents**: data an agent reads goes to its model provider, so MCP clients get **redacted** personal data by default (`privacy.mcpPersonalData`), and every read is audited with the agent's name. 47 privacy tools let agents do all of the above.

Screenshots: [Privacy tab](docs/screenshots/web-privacy-tab.png) · [consent on the welcome page](docs/screenshots/web-privacy-respondent-consent.png) · [privacy receipt](docs/screenshots/web-privacy-receipt.png) · [checklist](docs/screenshots/web-privacy-checklist.png) · [requests](docs/screenshots/web-privacy-requests.png) · [retention and backups](docs/screenshots/web-privacy-retention.png) · [breaches](docs/screenshots/web-privacy-breaches.png) · [data flows](docs/screenshots/web-privacy-flows.png) · [records](docs/screenshots/web-privacy-records.png) · [two-factor sign-in](docs/screenshots/web-privacy-2fa-signin.png).

### Roles

| Role | Can |
|---|---|
| viewer | see surveys, logic, quotas, preview, versions, responses (personal data redacted unless granted), results; download exports (redacted) |
| editor | everything a viewer can, plus design, save drafts, publish, switch or restore versions, unpublish, open/close, archive, duplicate, delete responses, email campaigns |
| admin | everything, plus the Admin dashboard (settings, database, tokens, audit log), users, mail accounts and deleting surveys |
| privacy officer (a flag on any user) | the Privacy centre: requests, consent records, retention, backups, breaches, data flows, records and privacy settings |

The UI has no survey logic of its own: every action is a call to `/api/tools/<name>`, which runs the **MCP server's tool handlers** (same input checks, same edit operations, same results), and the preview runs the shared engine in the browser. So anything done in the UI can be done by an agent over MCP and the other way round; both use revision checks, so an agent's edit and a UI edit never overwrite each other silently. For UI development: `npm run dev:api` and `npm run dev:web` (Vite on :5173).

## Databases

| Engine | Tested version | `WEXMIRA_DB_URL` |
|---|---|---|
| SQLite (default) | 3.46 | `sqlite:./wexmira.db` (or set `WEXMIRA_DB` to a file path) |
| PostgreSQL | 16 | `postgres://user:pass@host:5432/wexmira` |
| MySQL | 8.4 | `mysql://user:pass@host:3306/wexmira` |
| MariaDB | 11.4 | `mariadb://user:pass@host:3306/wexmira` |
| SQL Server | 2022 | `mssql://user:pass@host:1433/wexmira?trustServerCertificate=true` |
| CockroachDB | 24.3 | `cockroachdb://user@host:26257/wexmira` |

Tables are created and migrated automatically. `npm run db:check` tests a connection; **Admin › Database** (or `npm run db:copy -- <url>`) copies everything to another engine and makes JSON backups; `npm run test:engines` runs the storage, GDPR privacy and MCP tests on every engine in throwaway Docker containers. Not supported: Oracle, MongoDB, D1/libSQL (yet). Details: [docs/DATABASES.md](docs/DATABASES.md).

## More screenshots

### Live instance, light mode (1 Dec 2026)

The local instance on :8787 with the Brightcart sample survey and its responses.

| | |
|---|---|
| ![Home](docs/screenshots/live-home-light.png) Home: welcome, key numbers, recent surveys, responses chart, quick actions. | ![Surveys](docs/screenshots/live-surveys-light.png) Surveys list. |
| ![Results](docs/screenshots/live-results-light.png) Results of the Brightcart survey. | ![Settings](docs/screenshots/live-settings-light.png) Admin › General settings. |

### Full-width layout at 1366, 1920 and 2560 px and on a tablet (1 Dec 2026)

The live instance with the Brightcart sample; all sizes are in `docs/screenshots/width-<page>-<size>.png` (home, surveys, editor, results, layout, settings, respond).

| | |
|---|---|
| ![Home 1920](docs/screenshots/width-home-1920.png) Home at 1920 px. | ![Editor 1366](docs/screenshots/width-editor-1366.png) Editor at 1366 px. |
| ![Dashboard layout 2560](docs/screenshots/width-layout-2560.png) Dashboard layout editor at 2560 px. | ![Surveys tablet](docs/screenshots/width-surveys-tablet.png) Surveys on a tablet (820 px). |

### Redesigned web app, light and dark (1 Dec 2026)

Made with `npm run screenshots:themes` (a throwaway server with the example survey and 40 sample responses).

| Light | Dark |
|---|---|
| ![Home, light](docs/screenshots/ui-home-light.png) Home. | ![Home, dark](docs/screenshots/ui-home-dark.png) Home in dark mode. ![Home, phone](docs/screenshots/ui-home-phone.png) |
| ![Surveys, light](docs/screenshots/ui-surveys-light.png) Surveys: create bar, status tabs, search. | ![Surveys, dark](docs/screenshots/ui-surveys-dark.png) The same page in dark mode. |
| ![Design, light](docs/screenshots/ui-design-light.png) Design: toolbox, canvas, properties; breadcrumbs and survey header with undo, save draft, publish. | ![Design, dark](docs/screenshots/ui-design-dark.png) Design in dark mode. |
| ![Results, light](docs/screenshots/ui-results-light.png) Results: KPI cards, quotas, a chart per question. | ![Dashboard, dark](docs/screenshots/ui-dashboard-dark.png) Dashboard charts in dark mode. |
| ![Admin overview, light](docs/screenshots/ui-admin-overview-light.png) Admin overview with the section menu. | ![Admin overview, dark](docs/screenshots/ui-admin-overview-dark.png) Admin overview in dark mode. |
| ![Theme, light](docs/screenshots/ui-theme-light.png) Theme designer with the live preview. | ![Responses, dark](docs/screenshots/ui-responses-dark.png) Responses in dark mode. |
| ![Sign in, light](docs/screenshots/ui-sign-in-light.png) Sign-in page. | ![Sign in, dark](docs/screenshots/ui-sign-in-dark.png) Sign-in page in dark mode. |
| ![Respondent welcome](docs/screenshots/ui-respond-welcome-phone.png) The default survey look on a phone. ![Respondent page](docs/screenshots/ui-respond-page-phone.png) A page with a chosen answer. | ![Respondent dark](docs/screenshots/ui-respond-welcome-dark.png) A survey with `mode: "auto"` on a device set to dark. ![Phone menu](docs/screenshots/ui-menu-phone.png) The app's menu on a phone. |

### Dashboard layouts (1 Dec 2026)

A dashboard laid out by an agent with the MCP layout tools (`npm run dashboard:demo`), rendered at desktop, tablet and phone width, and the layout editor in the web app:

| | |
|---|---|
| ![Dashboard laid out by an agent, desktop](docs/screenshots/dashboard-layout-desktop.png) | ![The same dashboard on a phone](docs/screenshots/dashboard-layout-phone.png) |
| ![Layout editor](docs/screenshots/web-dashboard-layout-editor.png) | ![Read-only link](docs/screenshots/web-dashboard-shared.png) |

Also: `dashboard-layout-tablet.png`, `web-dashboard-layout-view.png`, `web-dashboard-layout-phone.png`, `web-dashboard-share.png`, and `dashboard-layout-grid.txt` (what `get_dashboard_layout` tells an agent).

### Survey look (1 Dec 2026)

The respondent screens are real `preview_survey_screenshot` renders of a designed sample survey (`npm run look:demo`); the designer pages come from the browser test (`apps/web/tests/look.test.mjs`).

| | |
|---|---|
| ![Welcome](docs/screenshots/look-welcome.png) Welcome page: split layout with a hero picture, logo and header, gradient background, footer links. | ![Page](docs/screenshots/look-page.png) A page: step progress bar, question picture on the right, image-picker answers. |
| ![Thank-you](docs/screenshots/look-thanks.png) Thank-you page with a code, a link button and the redirect countdown. | ![Quota full](docs/screenshots/look-quota-full.png) Quota-full end page with the picture as its background. |
| ![Closed](docs/screenshots/look-closed.png) Closed page with a countdown to the next wave. | ![Phone](docs/screenshots/look-page-mobile.png) The same page on a phone. |
| ![Theme designer](docs/screenshots/web-theme-designer.png) Theme designer: built-in and saved themes, sections for colours, fonts, layout, background, logo, header and footer, sandboxed custom CSS, live preview. | ![Screens designer](docs/screenshots/web-screens-designer.png) Screens: welcome, end, quota-full and closed pages with content blocks. |
| ![Media library](docs/screenshots/web-media-library.png) Media library: upload, alt text, size, where each picture is used. | ![Dark](docs/screenshots/look-welcome-dark.png) Mode "auto" on a device set to dark. |

### Admin dashboard and versions (1 Dec 2026, before the redesign)

Real captures from the browser tests (`apps/web/tests/admin.test.mjs`, `versions.test.mjs`) and from the local instance with the Brightcart sample survey.

| | |
|---|---|
| ![Admin overview](docs/screenshots/web-admin-overview.png) Admin overview: key numbers, completes per day, top surveys, activity, system. | ![General settings](docs/screenshots/web-admin-general.png) General settings: name and brand colour apply at once; a value fixed by an environment variable is read-only. |
| ![Database](docs/screenshots/web-admin-database.png) Database: engine and migrations, connection test, copy to another database, backup and restore. | ![Email](docs/screenshots/web-admin-email.png) Email: the queue (filters, retry, cancel, pause all sending), accounts, limits, bounces. |
| ![Tokens](docs/screenshots/web-admin-tokens.png) An MCP token, shown once, with the Claude Code command and the config for other clients. | ![Audit log](docs/screenshots/web-admin-audit.png) Audit log with filters and details. |
| ![Versions](docs/screenshots/web-versions.png) Versions: the draft, every published version with responses, make live, preview, restore, history. | ![Compare](docs/screenshots/web-versions-compare.png) Compare live vs draft, field by field. |
| ![Health](docs/screenshots/web-admin-health.png) System health. | ![Brightcart versions](docs/screenshots/sample-brightcart-versions.png) The Brightcart sample survey's version history on the local instance. |

### Web UI (1 Dec 2026, before the redesign)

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
| ![Connection check](docs/screenshots/db-check.png) `db-check` on all six engines. | ![npm test](docs/screenshots/tests-sqlite.png) `npm test` on SQLite (30 Nov capture, 58 tests then; 169 now), 1 skipped: the server-engine suite, which needs Docker. |
| ![Survey definition](docs/screenshots/survey-definition.png) A survey definition: welcome page, screener with screen-out, NPS branching, quota and endings. | ![Unsubscribe page](docs/screenshots/api-unsubscribe.png) The API's one-click unsubscribe page (from an invitation token). ![Public survey JSON](docs/screenshots/api-public-survey.png) The public survey endpoint the runner will use. |

The terminal pictures are the commands' real output, rendered unchanged into a terminal frame (long runs are cut where marked).

## Layout

| Path | What it is |
|---|---|
| `packages/schema` | Survey format v1 (Zod → `survey.schema.json`), validator, engine (branching, piping, quotas, expressions, quiz, timers), edit operations, SurveyJS importer, example `examples/cx-nps.json` |
| `packages/db` | Store on Kysely for SQLite, PostgreSQL, MySQL, MariaDB, SQL Server, CockroachDB (drafts, versions and their history, responses, quotas, contacts, suppressions, mail accounts, campaigns, email queue, settings, API/MCP tokens, audit log); backup, restore and copy between engines |
| `packages/mail` | Provider presets, invitation templates, queue worker with rate limits, retries and RFC 8058 one-click unsubscribe |
| `packages/exports` | One codebook → CSV, XLSX, SPSS .sav; Dashboard analytics |
| `packages/pdf` | Paper questionnaire, response and results-report PDFs (printed with the installed Chrome/Edge) |
| `packages/mcp` | MCP server, 190 tools ([docs/MCP-TOOLS.md](docs/MCP-TOOLS.md)), on stdio and (in the API server) over HTTP at `/mcp` |
| `apps/api` | HTTP API: public survey + responses, unsubscribe pages, exports, sign-in and users, versions, `/api/admin/*`, `/api/tools/<name>` (the MCP tool handlers), `/mcp`, serves the web app |
| `apps/web` | Web UI (React 19 + Vite): surveys, design, logic and quotas, preview, versions, responses, results, users, admin dashboard; browser tests in `apps/web/tests` |
| `docker/test-dbs.compose.yml` | Throwaway database servers for `npm run test:engines` |

## Scripts

`npm start` · `npm run audit:verify` · `npm run secrets:rotate` · `npm run build` · `npm run build:web` · `npm test` · `npm run test:ui` · `npm run screenshots` · `npm run screenshots:themes` · `npm run look:demo` · `npm run dashboard:demo` · `npm run dev:web` · `npm run test:engines` · `npm run db:check` · `npm run db:copy` · `npm run validate -- file.json` · `npm run schema:json` · `npm run docs:tools` · `npm run sample:exports`

## Licence

Apache-2.0, Copyright 2026 Inceptcia. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Our own implementation; see [docs/CLEAN-ROOM.md](docs/CLEAN-ROOM.md).

- **Third-party software:** the run-time npm dependencies and their licences are listed in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) (regenerate with `npm run licenses`). The bundled **Inter** and **Fraunces** fonts are under the SIL Open Font License 1.1 ([licenses/fonts/](licenses/fonts/)); icons are Lucide (ISC).
- **Images:** the showcase surveys, their illustrations and backgrounds, and all screenshots in `docs/screenshots/` are original, generated for this project; the brands shown in them are made up. They are covered by the same Apache-2.0 licence.
