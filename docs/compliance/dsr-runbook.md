# Runbook: requests from people (data subject requests)

> A working guide, not legal advice. Deadlines: **one calendar month** from receipt (extendable by two months
> for complex or numerous requests, telling the person within the first month); complaints acknowledged within
> 30 days (UK). Free of charge as a rule.

## 1. Record it the day it arrives

Privacy › Requests › *New request* (or `create_subject_request`): type, the person's email or a response id,
the date received, how you checked their identity, notes. The deadline is computed; overdue and nearly-due
requests show on the checklist and as alerts.

**Identity**: ask only for what is proportionate. A reply from the email address on file is usually enough;
someone holding the survey's privacy receipt can act on that response themselves.

## 2. Find everything

*Find their data* (or `find_subject_data`) searches contacts and lists, responses (also found through a keyed
hash of email answers), the email queue, personal links, consent records, suppressions, earlier requests, the
audit log and export files written since their first answer. It also lists **who received data that may
include them** (exports, dashboard links, agent reads): note them for step 4.

Also check places outside Wexmira: exports people downloaded to their own computers, spreadsheets, your email
provider's sent folder, your CRM.

## 3. Act

| Request | In Wexmira | Notes |
|---|---|---|
| Access / portability | *JSON*, *CSV* or *Readable copy* (or `export_subject_data`) | Send the copy securely; include the Art. 15 information (it is in the copy). |
| Rectification | `rectify_response` / `rectify_contact` with a reason | The old value stays only in the audit log. |
| Erasure | *Erase their data* (or `erase_subject_data`, confirm) | Cascades everywhere; keeps only a hashed email on the suppression list so they are never emailed again. Tell them when it leaves the backups (date on Retention & backups). |
| Restriction | *Restrict* | Kept but not used until you lift it. |
| Objection | *Record objection* | Stops emails at once; for direct marketing the objection is absolute. |
| Withdraw consent | *Withdraw consent* | Answers that relied on it are restricted and an erasure request is opened. |
| Complaint | record type *complaint* | Acknowledge within 30 days; answer the substance. |

You may refuse manifestly unfounded or excessive requests: choose *refused*, give the reason and tell the person
they can complain to the supervisory authority.

## 4. Tell recipients (Art. 19)

For rectification, erasure and restriction, tell each recipient listed in step 2 (e.g. a colleague who
downloaded an export) unless impossible or disproportionate.

## 5. Reply and close

Reply in plain words within the deadline (or the extension), then *Mark done*. The register keeps the request
(email masked after an erasure) for `privacy.requestsYears` (3) as proof. `subject_request_stats` gives yearly
numbers.
