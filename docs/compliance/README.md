# Compliance templates

Templates and runbooks for organisations that run Wexmira. **They are templates, not legal advice**: adapt every
`[bracket]`, remove what doesn't apply and have them checked by your DPO or a lawyer. Wexmira can't make an
organisation compliant; see [`../GDPR.md`](../GDPR.md) for what the software does and what stays with you.

| File | What it is for |
|---|---|
| [`dpa-template.md`](dpa-template.md) | Data processing agreement (GDPR Art. 28), based on the EU Commission's standard contractual clauses (Implementing Decision 2021/915). For agencies hosting Wexmira for clients, and for your contracts with your own processors. |
| [`privacy-policy-template.md`](privacy-policy-template.md) | A full privacy policy for survey respondents and invited contacts (Art. 13 and 14). |
| [`privacy-notice-templates.md`](privacy-notice-templates.md) | Short notices for the welcome page in English, Sinhala and Tamil (native review needed), a child-friendly version and consent wordings. |
| [`subprocessors-template.md`](subprocessors-template.md) | Sub-processor register (Art. 28(2), 28(4)); Privacy › Data flows generates a filled-in draft. |
| [`dsr-runbook.md`](dsr-runbook.md) | Handling requests from people: access, copy, correction, erasure, restriction, objection, complaints. |
| [`breach-runbook.md`](breach-runbook.md) | What to do in the first 72 hours of a personal data breach (Art. 33-34). |
| [`retention-guide.md`](retention-guide.md) | Choosing retention periods, legal holds, backups and deletion inside the databases. |
| [`hardening.md`](hardening.md) | Self-hosting security: TLS, disk encryption, secrets and key rotation, database TLS, two-factor sign-in, network. |
| [`toms.md`](toms.md) | Technical and organisational measures (Art. 32) for your DPA annex and record of processing. |

Generated from your instance (Privacy section or MCP): the record of processing (`generate_ropa`), DPIA drafts
(`generate_dpia_draft`), the sub-processor register (`subprocessor_register`) and breach letters
(`breach_notice_template`).
