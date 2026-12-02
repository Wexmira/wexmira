# Runbook: personal data breach

> A working guide, not legal advice. GDPR Art. 33-34: notify the supervisory authority **within 72 hours of
> becoming aware** unless the breach is unlikely to result in a risk to people; tell the people affected
> without undue delay if the risk is **high**; document **every** breach, reported or not.

A breach is any loss of confidentiality, integrity or availability of personal data: an export emailed to the
wrong person, a stolen laptop with a backup, a leaked API or MCP token, a server compromise, ransomware, a
survey accidentally made public with identified answers.

## First hour

1. **Contain**: revoke leaked tokens (Admin › API keys & MCP), disable affected accounts, unpublish or close
   surveys, rotate `WEXMIRA_SECRET` if it may be exposed (`npm run secrets:rotate`), take a server offline.
2. **Record** it: Privacy › Breaches › *Record a breach* (or `log_breach`) with the time you became aware.
   The 72-hour clock starts there.
3. Tell your DPO / privacy officer (alerts go to `privacy.officerEmail`).

## First day

4. **Size it**: *Scope* (or `breach_scope`) counts responses, identified responses, contacts and data classes in
   the window, and access from the audit log (exports, agent reads, sign-ins). `npm run audit:verify` checks
   the audit log was not altered. Narrow it to what was actually exposed.
5. **Assess the risk**: what data, how many people, how sensitive (special categories?), was it encrypted (if
   encrypted with a key that was not compromised, notifying people may not be needed, Art. 34(3)(a)),
   likely consequences.

## Within 72 hours

6. **Notify the authority** unless unlikely to result in a risk: *Authority letter* (or `breach_notice_template`
   with kind authority) drafts the Art. 33(3) contents. Information can be given in phases. Then *Authority
   notified* in the register. If later than 72 hours, give the reasons.
7. **Tell the people affected** if the risk is high: *Letter to people* drafts a plain-language letter. Use
   `find_subject_data` / the breach scope to list them.

## Afterwards

8. Record your decision and its reasons in the breach (*decision*), the measures taken, and close it.
9. Fix the cause; review access, tokens and retention; update your DPIA if needed.
