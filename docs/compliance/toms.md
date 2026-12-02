# Technical and organisational measures (TOMs)

> For the annex of a DPA and the record of processing. The **technical** measures below are what Wexmira
> provides when configured as described in [`hardening.md`](hardening.md); the **organisational** ones are
> yours to fill in. Not legal advice.

## Technical measures in Wexmira

| Area | Measure |
|---|---|
| Confidentiality in transit | HTTPS required off localhost; HSTS; `Secure`, `HttpOnly`, `SameSite=Strict` session cookie; TLS required to SMTP; database TLS supported on every engine. |
| Confidentiality at rest | AES-256-GCM for mail credentials, secret settings, two-factor secrets, backups and (optional) special-category or all personal answers; key rotation script; disk encryption recommended. |
| Access control | Roles (viewer, editor, admin); per-user and per-token personal-data access (full, pseudonymised, redacted; viewers redacted by default); privacy-officer flag; per-survey access lists; token scopes, roles and expiry; two-factor sign-in (TOTP, recovery codes), enforceable for admins; scrypt password hashes; hashed tokens; sign-in rate limits. |
| Pseudonymisation and minimisation | Anonymous collection by default (no contact, invitation, IP or user agent); opt-in truncated IP; day-level timestamps; random response ids; HMAC pseudonyms in exports and for agents; "leave out personal questions" in exports; redacted data for AI agents by default. |
| Respondent privacy | No cookies or analytics on respondent pages; strict content security policy (no third-party requests); privacy notice and granular consent with proof (notice hash and version); privacy receipt for self-service. |
| Accountability | Hash-chained audit log of changes and of reads of personal data, including AI agents (client name and version); verification command; data flows and sub-processor register; Art. 30 record and DPIA drafts generated. |
| Data subject rights | Request register with deadlines; finder across all tables; JSON/CSV/HTML copies; rectification with reason; restriction; objection; consent withdrawal; erasure cascade with a ledger replayed after restores. |
| Storage limitation | Retention rules per survey and instance, daily purge with dry run and legal holds; expiring export files; rotated backups; SQLite secure delete and compaction. |
| Availability and resilience | Encrypted backups with manifest and rotation; restore and copy between engines (SQLite, PostgreSQL, CockroachDB, MySQL, MariaDB, SQL Server); transactional writes. |
| Incident response | Breach register with 72-hour clock, scope from the audit log, notice drafts; security alerts. |
| No telemetry | The software makes no calls to its authors. |

## Organisational measures (fill in)

* Data protection officer / privacy officer: `[ ]`
* Staff confidentiality and training: `[ ]`
* Access reviews (users, tokens): `[every ...]`
* Supplier management (DPAs, sub-processor changes): `[ ]`
* Backup and restore tests: `[every ...]`
* Incident response contacts: `[ ]`
* Physical security of the hosting: `[provider certifications, e.g. ISO 27001]`
