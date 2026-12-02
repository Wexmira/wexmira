# Sub-processor register (template)

> Template, not legal advice. Keep it current and tell clients about changes in advance if you host Wexmira for
> them (GDPR Art. 28(2), 28(4)). Privacy › Data flows › *Sub-processor register* generates a draft from your
> instance; record the country, safeguard and DPA for each flow first.

| Sub-processor | Service | Data involved | Location / region | Transfer safeguard | DPA signed | Since |
|---|---|---|---|---|---|---|
| `[Hetzner / OVH / AWS / Azure / ...]` | Server hosting (Wexmira app) | all survey data | `[Germany]` | in the EEA | `[yes, date]` | |
| `[managed PostgreSQL / MySQL provider]` | Database | all survey data | | | | |
| `[S3 / B2 / Azure Blob]` | Off-site backups (encrypted) | all survey data (encrypted) | | | | |
| `[Gmail / Microsoft 365 / SES / SendGrid / ...]` | Sending invitations | email addresses, names, survey links | | `[DPF / SCCs 2021/914]` | | |
| `[Anthropic / OpenAI / Google]` | AI agents over MCP | responses, redacted by default | `[United States]` | `[DPF / SCCs]` | | |
| `[Cloudflare / ...]` | DNS, TLS proxy, firewall (if used) | IP addresses, traffic | | | | |
| `[Sentry / ...]` | Error monitoring (if used) | possibly request data | | | | |

Wexmira itself is not a sub-processor: the software sends nothing to its authors.
