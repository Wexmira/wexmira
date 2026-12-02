# Data Processing Agreement (template)

> Template, not legal advice. Based on the structure of the European Commission's standard contractual clauses
> between controllers and processors (Implementing Decision (EU) 2021/915), which can be used as they are. Where
> this template and those clauses differ, consider using the official clauses and putting the Wexmira-specific
> details below in their annexes. Complete every `[bracket]`.

**Between** `[Client name, address]` ("the Controller") **and** `[Agency / host name, address]` ("the
Processor"), together "the Parties". Date: `[date]`.

## 1. Purpose and scope

1.1 The Processor runs the Wexmira survey software for the Controller and processes personal data on the
Controller's behalf as described in **Annex I**.

1.2 This agreement applies for as long as the Processor processes personal data for the Controller under
`[main agreement, date]`.

1.3 GDPR Art. 28(3) and (4) apply. Terms not defined here have the meaning given in the GDPR.

## 2. Instructions

2.1 The Processor processes personal data only on documented instructions from the Controller (this agreement,
the survey settings the Controller approves and written instructions), unless EU or member-state law requires
otherwise; it tells the Controller about such a requirement before processing unless the law forbids it.

2.2 The Processor tells the Controller at once if an instruction appears to infringe data protection law.

## 3. Confidentiality

People authorised to process the data are bound by confidentiality. Access in Wexmira is limited by role, the
personal-data permission and per-survey access lists (Annex II).

## 4. Security

The Processor implements at least the measures in **Annex II** and reviews them regularly.

## 5. Sub-processors

5.1 The Controller authorises the sub-processors in **Annex III**. The Processor gives `[30]` days' written
notice of any intended addition or replacement; the Controller may object on reasonable grounds.

5.2 The Processor imposes the same data protection obligations on each sub-processor by contract and remains
liable for them.

## 6. International transfers

Transfers outside the EEA happen only as listed in Annex III, under an adequacy decision or the Commission's
standard contractual clauses (Decision (EU) 2021/914) with a transfer impact assessment. AI model providers used
through MCP agents are listed there; by default Wexmira shows them only redacted personal data.

## 7. Assistance with data subject rights

The Processor helps the Controller answer requests (access, rectification, erasure, restriction, portability,
objection) within the time limits, using Wexmira's request register, finder, copy and erasure tools, and
forwards any request it receives directly within `[2]` working days.

## 8. Breaches

The Processor notifies the Controller without undue delay and within `[24]` hours of becoming aware of a
personal data breach, with the information in Art. 33(3) as far as available, recorded in Wexmira's breach
register, and helps the Controller notify the authority and the people affected.

## 9. Other assistance

The Processor helps the Controller with DPIAs and prior consultation (Art. 35-36), taking into account the
nature of the processing (Wexmira's DPIA screening and draft per survey).

## 10. Deletion or return at the end

At the end of the services the Processor, at the Controller's choice, returns the data (full Wexmira backup or
CSV/XLSX/SAV exports and subject copies) and deletes it, including from backups by the end of their rotation
(`[35]` days, see Annex II), and confirms in writing. Erasures are kept effective in backups by Wexmira's
erasure ledger until then.

## 11. Audits

The Processor makes available the information needed to show compliance (record of processing, audit log and
its hash-chain check, retention log, data flows) and allows audits by the Controller or an auditor it mandates,
with `[30]` days' notice.

## 12. Liability and order of precedence

`[as in the main agreement]`. If this agreement conflicts with the main agreement on data protection, this
agreement prevails.

Signed for the Controller: `[name, role, date]`   Signed for the Processor: `[name, role, date]`

---

## Annex I: Description of the processing

* **Categories of data subjects**: survey respondents; contacts invited by email or personal link; `[staff of
  the Controller using Wexmira]`.
* **Categories of personal data**: survey answers (see the record of processing for each survey); contact
  details (email, name, attributes); consent decisions; optional IP address (truncated) and user agent; email
  delivery records; audit-log entries.
* **Special categories**: `[none / health / ... with the Art. 9(2) condition]`.
* **Nature and purpose**: designing surveys, collecting answers, sending invitations and reminders, analysing
  and exporting results for `[purposes]`.
* **Duration**: `[term]`; retention per survey as configured (Annex II).

## Annex II: Technical and organisational measures

See [`toms.md`](toms.md) and add the hosting-specific measures: data centre location `[ ]`, disk encryption
`[ ]`, backup location and retention `[ ]`, access reviews `[ ]`, staff training `[ ]`, incident contacts `[ ]`.

## Annex III: Authorised sub-processors

| Sub-processor | Service | Location | Transfer safeguard |
|---|---|---|---|
| `[hosting company]` | servers | `[country]` | `[EEA / adequacy / SCCs]` |
| `[managed database]` | database | | |
| `[email provider]` | sending invitations | | |
| `[backup storage]` | off-site backups | | |
| `[AI provider]` | coding agents over MCP (redacted data) | | |

Privacy › Data flows › *Sub-processor register* generates this table from the instance.
