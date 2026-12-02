# Retention guide

> Guidance, not legal advice. GDPR Art. 5(1)(e): keep identifiable data no longer than needed for its purpose,
> and tell people how long (or the criteria) in the notice (Art. 13(2)(a)).

## Choosing periods

| Data | Typical choice | Setting |
|---|---|---|
| Completed responses (customer feedback) | 12-24 months, then delete or anonymise | survey rule `responsesDays` + `action`, or `privacy.responsesDays` |
| Research data | the study's ethics approval / funder rules; anonymise early | survey rule; `detachIdentityDays` after fieldwork |
| Unfinished responses | 14-30 days | `partialsDays` / `privacy.partialsDays` (30) |
| Link between response and contact | end of fieldwork | `detachIdentityDays` |
| IP address / user agent (opt-in) | 7-30 days | `privacy.ipDays` (30) |
| Text of sent emails | 30 days | `privacy.mailBodiesDays` |
| Email delivery records | 1-2 years | `privacy.mailMetaDays` (730) |
| Contacts no longer invited | 1-3 years | `privacy.contactsInactiveDays` |
| Export files written on the server | hours | `privacy.exportsHours` (24) |
| Audit log | 1-6 years (as proof) | `privacy.auditDays` (0 = keep) |
| Closed privacy requests | 3 years | `privacy.requestsYears` |
| Backups | 30-90 days | `privacy.backupRetentionDays` (35) |

*Anonymise* keeps non-personal answers for statistics and removes the contact link, invitation, IP, hidden
fields, comments, receipts and answers to personal questions. Free-text answers that are not marked personal
are kept: mark them `personal` if people may write identifying details.

## Running it

The daily job (`privacy.retentionAuto`) applies the rules; *Dry run* shows what would go; *Run now* applies them
at once. **Legal hold** on a survey (`legalHold`) or a contact (`set_legal_hold`) pauses deletion during a
dispute or investigation. The retention log keeps counts only.

## Backups and the database engines

See [`../GDPR.md`](../GDPR.md#deleted-data-inside-the-database): encrypted rotated backups with a manifest, the
erasure ledger replayed after restores, and the engine settings (SQLite secure delete and VACUUM, PostgreSQL
VACUUM and WAL archive retention, MySQL/MariaDB binlog expiry, SQL Server log backups, managed snapshots).
Your own database dumps and snapshots must follow the same backup retention.
