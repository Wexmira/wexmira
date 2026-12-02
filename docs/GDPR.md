# Wexmira and the GDPR

> **Read this first.** Software alone cannot make an organisation GDPR compliant, and nothing in Wexmira or in
> this document is legal advice. The duties fall on the **organisation** that decides why and how survey data is
> used (the *controller*): choosing a lawful basis, writing a truthful privacy notice, signing contracts with
> its suppliers, training staff, running its servers securely and answering people on time. Wexmira gives you
> safe defaults, tools that make those duties cheaper to carry out, and records that show you did. Check your
> set-up with your data protection officer (DPO) or a lawyer, especially for health or other sensitive data,
> children, research exemptions and transfers outside Europe.

This guide explains, in plain words, what Wexmira does for each part of the GDPR, what you still have to do, and
how to set it up. Templates (data processing agreement, privacy policy, notices, runbooks) are in
[`docs/compliance/`](compliance/README.md). The same rules work for the UK GDPR; notes on other laws are at the
end.

## Who is responsible

| You run Wexmira... | Controller | Processors you need a contract (DPA) with |
|---|---|---|
| for your own surveys | your organisation | your hosting or VPS company, managed database, email provider, backup storage, and the AI company behind any agent that reads responses over MCP |
| for clients (an agency) | each client | you are their processor; your suppliers are sub-processors ([DPA template](compliance/dpa-template.md)) |

The Wexmira project itself is neither: **Wexmira sends nothing home** (no telemetry, no update checks, no
licence server). The only outbound connections are the ones you configure: your mail server, your database,
your bounce webhook, and pictures an agent explicitly asks to import (`upload_image` with a URL). A test
(`apps/api/src/privacy.test.ts`, "no telemetry") checks the code for other outbound calls.

## Where to find things

* **Survey › Privacy tab**: the privacy check, the notice, consent checkboxes, what is collected, the
  personal-data inventory (data class per question), the retention rule, audience and special data, the DPIA
  screening.
* **Privacy** (sidebar, for admins and *privacy officers*): the GDPR checklist and alerts, requests from people,
  consent records, retention and backups, the breach register, data flows, the record of processing and DPIA
  drafts, and the privacy settings. Admin › *GDPR & privacy* links there.
* **MCP**: 47 privacy tools (see [`MCP-TOOLS.md`](MCP-TOOLS.md)): `set_privacy_notice`, `set_consent_items`,
  `set_data_class`, `privacy_check`, `create_subject_request`, `find_subject_data`, `erase_subject_data`,
  `generate_ropa`, `log_breach` and more. Agents can do everything the web UI does.
* **Respondents**: the notice on the welcome page, a *Privacy* link under every page, and a *privacy receipt*
  link at the end (`/p/<receipt>`) to see, download, correct, withdraw consent or delete their answers.

## 1. Lawful basis, notice and consent (Art. 6, 7, 12-14)

* Each survey has a **privacy notice** (`privacy.notice`): a short text on the welcome page and a full one behind
  the *Privacy* link, in every survey language, with a version. Controllers, purposes (each with its **Art. 6
  lawful basis**), recipients, transfers, retention, rights and the supervisory authority are filled from the
  survey or, when left out, from the instance's privacy settings. The public notice page is
  `/p/notice/<survey>`; every invitation email links to it (Art. 14 information at the first contact).
* **Consent checkboxes** (`privacy.consent`) are granular (one per purpose), **never pre-ticked** (publishing
  refuses `defaultChecked`), and required ones must be ticked before the survey starts. The server refuses
  answers without them.
* Every decision is stored in the append-only **consent records** with the survey version, the notice version,
  the **SHA-256 of the exact notice text** shown in that language, the source and the time. Withdrawal is one
  click on the receipt page (or `withdraw_consent`); it is stamped on the record. When the processing relied on
  that consent, the answers are **restricted at once** and an erasure request is opened. Response exports (CSV,
  Excel, SPSS) have one `consent_<item>` column per consent item: 1 agreed, 0 refused, 2 agreed and later
  withdrawn.
* **The publish check** (`privacy_check`, run on every publish) refuses surveys that collect personal data
  without a notice, special-category data without an Art. 9 condition, pre-ticked consent and consent items
  pointing at unknown purposes. It warns about missing retention rules, missing controllers or purposes,
  "anonymous" surveys that ask for identifying data, external resources, and questions that look sensitive.
  Admins can relax it to *warn* (`privacy.publishCheck`).

*You still decide*: the lawful basis, the wording of the notice (templates in
[`compliance/privacy-notice-templates.md`](compliance/privacy-notice-templates.md); Sinhala and Tamil need
native review), and whether consent is the right basis at all (for most customer feedback, legitimate interests
with an easy opt-out is more usual).

## 2. Data minimisation and anonymous surveys (Art. 5(1)(c), 25)

* **Anonymous is the default.** An anonymous survey stores no contact, no invitation link, **no IP address, no
  user agent** and **no keyed email hash** (also not on its consent records), whatever else is set, so the
  finder can't locate an anonymous answer by email. Hidden fields filled from the contact list on email
  invitations and personal links (the email, customer ids and other attributes) are **dropped** before the
  response is stored; values in the survey link's own URL are kept, so never put names, emails or customer ids
  there. The invitation is still marked as answered, but with the **day only** (shown as 12:00 UTC), so it
  can't be joined to the response by time. With few answers on one day, the day itself can still narrow it
  down: send to larger lists for anonymous surveys.
* IP addresses and user agents are **opt-in per survey** and only for identified surveys: `off`, `truncated`
  (last part zeroed: still pseudonymous personal data) or `full`. They are cleared after `privacy.ipDays` (30).
* Response times can be rounded to the day (`privacy.collection.timestamps = day`).
* Response ids are random UUIDs; exports can **pseudonymise** them (HMAC-SHA256 per survey, so the same
  response has the same pseudonym in every export of that survey but can't be joined across surveys) and can
  **leave out personal columns**.
* The check warns when an "anonymous" survey has email, phone, file or signature questions, free-text
  questions where people may type their names, or hidden fields (see above).

## 3. Data classes and special categories (Art. 9, 10)

Every question has a **data class**: `none`, `personal`, `special` (health, ethnicity, religion, politics,
union membership, sexuality, biometrics, genetics) or `criminal`. Email and phone questions, file uploads and
signatures are `personal` by default. A **keyword detector** (English, Sinhala, Tamil; the Sinhala and Tamil
lists need native review) suggests `special` or `criminal` and the editor and agents see the suggestion. The
class decides redaction, encryption at rest, the export option "leave out personal questions", the inventory
and the record of processing. Special data needs `privacy.specialCategoryCondition` (the Art. 9(2) letter and
text) before publishing; with explicit consent (letter *a*) a required consent checkbox is enforced.

## 4. People's rights (Art. 12-22)

* **Requests register** (Privacy › Requests, `create_subject_request`): access, portability, rectification,
  erasure, restriction, objection, withdrawal of consent and complaints. The deadline is **one calendar month**
  from receipt (31 January → 28 February), extendable by two months with a reason; complaints are acknowledged
  within 30 days. Overdue and nearly-due requests appear in the checklist and the alerts. `subject_request_stats`
  gives yearly numbers for accountability.
* **Finder** (`find_subject_data`): one search by email, response id or contact id across contacts and lists,
  responses (also those found through a keyed hash of an email answer, without decrypting anything), the email
  queue, personal links, consent records, suppressions, privacy requests, the audit log and export files written
  after their first response. It also lists **who received data that may include them** (exports, read-only
  dashboard links, agent reads) for Art. 19 notifications.
* **Copy** (`export_subject_data`, Privacy › Requests › JSON / CSV / Readable copy): `data.json` in a
  documented machine-readable format (`wexmira-subject-data` v1), a flat `data.csv` and a readable HTML page,
  with the Art. 15 information (purposes, bases, recipients, retention, rights, source).
* **Rectification** (`rectify_response`, `rectify_contact`): a reason is required and the old value is kept
  **only** in the audit log.
* **Restriction** (`restrict_subject`): restricted responses and contacts are kept but left out of exports,
  results, dashboards, response counts (`response_summary` lists them separately as `restricted`), email sends
  and agent reads until lifted.
* **Objection** (`record_objection`): the address goes on the suppression list at once and the objection is
  recorded.
* **Erasure** (`erase_subject_data`, *Erase their data*): a cascade through responses (quota slots given back),
  consent records (the decision is kept without identity), the email queue (queued mails cancelled; address,
  subject and text blanked), personal links, list memberships, contacts, the audit log (targets and details
  naming them are redacted; the hash chain still verifies), privacy requests (email masked), **cached export
  files** of their surveys and **every copy made for their own access requests** (`export_subject_data`). Only
  a **keyed hash** of their email stays on the suppression list, so they are never emailed again
  (say so in your notice).
* **Respondent self-service**: the *privacy receipt* link on the end page (per survey, on by default) lets the
  respondent view, download (JSON/CSV), withdraw consent, ask for a correction and delete their own answers,
  without an account. Holding the receipt gives access to that one response only; keep it private.

## 5. Retention and deletion (Art. 5(1)(e), 17)

* Instance defaults (Privacy › Settings or *Retention & backups*) and **per-survey rules** (`set_retention_policy`)
  that win over them: responses after N days (delete or anonymise), unfinished responses (30 days by default),
  unlinking contacts from responses after fieldwork, IP addresses and user agents (30 days), the text of sent
  emails (30 days), email queue records (2 years), export files (24 hours), inactive contacts, the audit log
  and closed requests (3 years).
* A **daily job** applies them (`privacy.retentionAuto`). **Legal hold** pauses a survey or a contact. The
  **dry run** shows what would go; the log keeps **counts only**.

### Deleted data inside the database

Databases keep deleted rows for a while. What Wexmira does and what you should set:

| Engine | Wexmira | You |
|---|---|---|
| SQLite | `PRAGMA secure_delete = ON` (deleted rows are overwritten), then a WAL checkpoint and `VACUUM` after erasures and purges (`privacy.vacuumAfterErase`). A test checks the erased email is gone from the file. | Put the file on an encrypted disk. |
| PostgreSQL / CockroachDB | deletes rows | Let autovacuum run (or `VACUUM` after large erasures); keep WAL archives and point-in-time recovery no longer than your backup retention. CockroachDB: `gc.ttlseconds` and zone configs pin data to regions. |
| MySQL / MariaDB | deletes rows | Set `binlog_expire_logs_seconds` (MySQL) / `binlog_expire_logs_days` (MariaDB) to your backup retention; `OPTIMIZE TABLE` after large erasures. |
| SQL Server | deletes rows | Limit transaction-log backup retention; rebuild indexes after large erasures. |
| Managed databases (RDS, Cloud SQL, Azure) | deletes rows | Their automated snapshots and point-in-time windows are backups: set their retention, and list the provider as a processor. |

The finder, restriction, consent withdrawal, erasure (with and without a contact), retention and ledger replay
run in `npm run test:engines` on every engine (PostgreSQL 16, MySQL 8.4, MariaDB 11.4, SQL Server 2022,
CockroachDB 24.3; last run for 0.3.0 on 3 Dec 2026, all passed) and in every `npm test` on SQLite.

### Backups

* **Privacy › Retention & backups › Back up now** (or `create_backup`, or the daily job with
  `privacy.backupAuto`) writes a full backup to `privacy.backupDir`, **encrypted with AES-256-GCM** using
  `WEXMIRA_SECRET` when `privacy.backupEncrypt` is on (the default), adds it to `manifest.json` and deletes files
  older than `privacy.backupRetentionDays` (35). The page states the date by which erased data has left every
  backup file; tell people that date when they ask for erasure.
* **Restoring never brings erased people back.** The *erasure ledger* (keyed hashes and random ids only) is
  kept across a restore and replayed, and it is replayed again every time the server starts, so a database
  restored outside Wexmira is cleaned too. Regulators accept that backups are overwritten on their normal
  schedule as long as the data is "beyond use" in the meantime; the ledger does that.
* Copy backups off-site only to storage you have a contract with, in a region you can name in your record of
  processing. Database-level backups you make yourself (pg_dump, snapshots) follow your own retention: keep it
  no longer than Wexmira's.
* Email providers keep their own copies and logs of sent mail (Gmail's *Sent* folder, SES and SendGrid logs).
  Wexmira can't delete those: set their retention where the provider allows it and mention it in your record.

## 6. Security (Art. 32)

* **Transport**: Wexmira refuses plain HTTP from other machines (only this computer may use `http://`). Put it
  behind a TLS proxy (Caddy, nginx, Traefik, a cloud load balancer) and set `WEXMIRA_TRUST_PROXY=1` so it
  trusts `X-Forwarded-Proto`; `WEXMIRA_ALLOW_HTTP=1` lifts the rule on a trusted network. With an `https://`
  base URL it sends **HSTS**; cookies are `HttpOnly`, `SameSite=Strict` and `Secure`. SMTP connections must use
  TLS (`email.requireTls`, local test servers exempt). For the database use TLS too:
  `postgres://...?sslmode=require` (or `verify-full`), MySQL `?ssl=true`, SQL Server `encrypt=true`. See the
  [hardening guide](compliance/hardening.md).
* **Encryption at rest**: use disk or volume encryption (BitLocker, LUKS, cloud volume encryption) for the
  server, the database and backups. On top of that Wexmira encrypts mail credentials, secret settings and
  two-factor secrets with `WEXMIRA_SECRET`, and can encrypt **answers to special-category or all personal
  questions** (`privacy.encryptAnswers`): they are kept in an encrypted column and only readable with the
  secret. **Losing `WEXMIRA_SECRET` loses those answers, encrypted backups and mail passwords**: keep it in a
  password manager or secret store. Change it with `npm run secrets:rotate` (re-encrypts everything in one
  transaction). Keep `WEXMIRA_PEPPER` (16+ characters) outside the database too: it keys the email hashes and
  pseudonyms.
* **Accounts**: two-factor sign-in with an authenticator app and ten one-time recovery codes (Account page);
  `security.require2faAdmins` makes admins set it up at their next sign-in. Passwords are scrypt-hashed,
  sign-in is rate limited, failed sign-ins are logged and raise an alert.
* **Least privilege**: roles (viewer, editor, admin), a **personal-data permission** per user (full,
  pseudonymised, redacted). Only **admins** see personal data by default: **editors and viewers are redacted**,
  so they can't see or export respondents' personal answers, contacts' addresses, the email queue's recipients
  or personal links' owners; an admin can give one editor full access on the Users page. **Deleting a
  response** (`delete_response`) is GDPR administration, like erasure: admins and privacy officers only.
  **Privacy officers** (requests, retention, breaches, records, privacy settings and the audit log without
  being admins),
  **per-survey access lists**, and API/MCP tokens with their own role, personal-data level, survey scope and
  expiry.
* **Audit log**: changes **and reads of personal data** (responses, exports, PDFs, subject searches, consent
  records, contact lists), sign-ins and failed sign-ins, settings, tokens, purges, restores, with the actor's
  type (web user, API key, MCP client named from the MCP handshake, respondent, system). Entries form a **hash
  chain**: `npm run audit:verify` or Privacy › Records › *Verify hash chain* shows edited or deleted entries.
* **Alerts** (Privacy › Checklist, `security_alerts`): failed sign-ins, large exports, new admins, privacy
  setting changes, restores, bulk agent reads, tokens with full personal data, breach and request deadlines.
  Set `privacy.officerEmail`: warnings and critical alerts are **emailed** there with the default mail account
  (the server checks every hour; each alert at most once a day).

## 7. AI agents over MCP

This is the part most often missed. **Every response an agent reads through MCP is sent to that agent's model
provider** (Anthropic for Claude Code, OpenAI for Codex, Google for Antigravity...). That makes the provider a
recipient, usually a processor, and often a transfer outside the EEA.

* By default agents get **redacted** responses (`privacy.mcpPersonalData = redacted`): answers to personal and
  special questions become `[redacted]`, hidden fields too, email addresses, phone numbers and ID numbers are
  removed from free text, and contacts are dropped. *pseudonymised* gives contacts stable pseudonyms; *full* gives
  everything. MCP tokens can set their own level. Aggregates (counts, NPS, charts) still work.
* Tools that list people follow the same level: personal links, the email queue, the suppression list and
  the audit log show masked addresses (`a***@e***.com`) and no names without full access, and the audit log
  can't be searched for an email address.
* Every tool that returns personal data (also those lists, and reading the audit log itself) writes a
  `read_personal_data` audit entry with the client name and version (e.g. `mcp:claude-code/2.1`) or the token
  name.
* GDPR administration tools need an admin or privacy officer (web) or an admin token (HTTP MCP).
* List the AI provider in your record of processing and data flows, and have a DPA with it.

## 8. Cookies and third parties (ePrivacy Art. 5(3))

Respondent pages set **no cookies** and run **no analytics**. They load only from your server: fonts and icons
are bundled, and the respondent page sends a strict content security policy (`default-src 'self'`) that blocks
pictures, fonts and scripts from other servers, so no third party learns a respondent's IP address. Turn on
`privacy.allowExternalAssets` only if you accept that (the check warns about external pictures and fonts;
import them with `upload_image` instead). While it is off, custom CSS with `url(https://...)` is refused. Unfinished answers can be kept on the respondent's device so they can
resume (local storage, strictly necessary for a feature they use); turn it off per survey with
`privacy.collection.deviceStorage = false`. After the survey is finished nothing about the answers stays on the
device. The staff app uses one session cookie (strictly necessary).

## 9. Email (ePrivacy Art. 13, GDPR Art. 14 and 21)

* Campaigns have a **kind**: *research* (the default; market research is not direct marketing), *transactional*
  or *marketing*. Marketing campaigns only reach contacts with `lawfulBasis` *consent* or *soft_opt_in*.
* Contacts carry their lawful basis, consent source, time and text version; `privacy.requireContactBasis`
  refuses imports without a basis.
* Every invitation has a one-click unsubscribe (RFC 8058) and a link to the survey's privacy notice. Suppressed,
  restricted and erased addresses are never emailed; reminders are capped (`email.maxReminders`, 2). Open and
  click tracking do not exist.

## 10. Accountability documents

* **Record of processing (Art. 30)**: Privacy › Records (Markdown/CSV) or `generate_ropa`, built from each
  survey's controllers (with their DPO), purposes, data classes, recipients, transfers, retention and the
  technical measures; the header names the instance's controller (or, when none is set, the controllers the
  surveys name), the DPO and the supervisory authority (`privacy.authorityName`, `privacy.authorityUrl`).
* **Read-only dashboard links** (`share_dashboard`) never show free text (open-text answers, samples, word
  clouds) and hide every number based on fewer than `privacy.minCellSize` responses (5): the whole dashboard
  when the base is smaller, else the cross-tab columns, NPS segments, cards and charts resting on a smaller
  group, so nobody can be singled out. The PDF of a share link follows the same rules. Most
  organisations running regular surveys need one even under 250 staff.
* **DPIA (Art. 35)**: each survey's Privacy tab screens it against the WP248 criteria (two or more usually mean
  a DPIA); `generate_dpia_draft` writes a draft to complete.
* **Data flows and sub-processors**: Privacy › Data flows lists where data goes (server, database, backups,
  each mail provider, AI agents and tokens, external hosts, webhooks); record the country, the transfer
  safeguard and the DPA for each; download the sub-processor register.
* **Breaches (Art. 33-34)**: Privacy › Breaches records every breach with its **72-hour** clock
  (`privacy.breachHours`), sizes it from the data and the audit log (`breach_scope`) and drafts the letters to
  the authority and to the people affected. See the [breach runbook](compliance/breach-runbook.md).
* **Checklist**: Privacy › Checklist shows what is configured and what is missing.

## 11. Children (Art. 8)

Mark `privacy.audience.childrenLikely`, set a minimum age and add an **age gate** (`add_age_gate`: a first
page that ends the survey for anyone younger). Where consent is the basis and the child is under the national
age (16 in most of the EU, 13 in the UK), turn on **parental consent**: `request_parental_consent` makes a
personal link for the child and sends the parent a confirmation page (`/pc/<token>`); the link only takes
answers after the parent confirms. Use anonymous collection where you can and a child-friendly notice
(template provided).

## 12. Data residency and hosting

GDPR doesn't require EU hosting, but where the server, the database, the backups and your processors are
decides which transfer rules apply. Self-hosting **is** the residency feature: you choose. Practical notes:

* Pick a hosting region in the EEA or a country with an adequacy decision (UK, Switzerland, Japan, Korea,
  Canada for commercial data, and others) to avoid most transfer paperwork. Record it in
  `privacy.hostingRegion`.
* Keep the database, backups and the mail provider in the same region where you can (SES, SendGrid and others
  let you choose).
* US providers under the EU-US Data Privacy Framework are covered by an adequacy decision; it was upheld by the
  General Court in September 2025 but is under appeal, so keep Standard Contractual Clauses in your contracts
  as a fall-back.
* AI providers behind MCP agents are usually in the US: redacted mode keeps personal data out of them.

## Set-up checklist

1. Set `WEXMIRA_SECRET` (and `WEXMIRA_PEPPER`) and keep copies safe.
2. Serve over HTTPS (proxy + `WEXMIRA_TRUST_PROXY=1`), base URL `https://...`.
3. Privacy › Settings: organisation, privacy contact, DPO, authority, policy URL, hosting region, alert address.
4. Turn on *Admins must use two-factor sign-in*; set up 2FA on your own account; mark a privacy officer.
5. Retention defaults and daily backups; check *Retention & backups* shows "encrypted".
6. For each survey: Privacy tab until the check is clean; publish.
7. Data flows: country, safeguard and DPA for each processor; sign DPAs ([template](compliance/dpa-template.md)).
8. Download the record of processing; keep it with your privacy documentation.
9. Read the [DSR runbook](compliance/dsr-runbook.md) and [breach runbook](compliance/breach-runbook.md).

## Other laws (short)

* **UK GDPR, Data Protection Act 2018, Data (Use and Access) Act 2025**: the same features apply. The ICO
  counts a calendar month for requests, searches must be "reasonable and proportionate", and since 19 June 2026
  organisations need a data protection **complaints procedure**: use the *complaint* request type. Children's
  consent age is 13; PECR governs email and cookies.
* **California (CCPA/CPRA)**, for businesses over its thresholds: rights to know, delete, correct and opt out,
  answered within **45 days**; the request register and finder cover the workflow (set the due date by hand).
* **Sri Lanka (Personal Data Protection Act No. 9 of 2022, amended 2025)**: according to secondary sources,
  the processing duties, controller/processor obligations, breach notification and cross-border rules start on
  **1 January 2027**, with individual rights and penalties later. Check the Gazette before relying on this.

*Last reviewed: December 2026. Not legal advice.*
