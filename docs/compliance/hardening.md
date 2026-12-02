# Self-hosting hardening guide

> Practical security for a Wexmira server (GDPR Art. 32: measures "appropriate to the risk"). Not legal advice.

## TLS everywhere

* **Browser to Wexmira**: run Wexmira behind a TLS proxy and set the base URL to `https://...`. Wexmira refuses
  plain HTTP from other machines; set `WEXMIRA_TRUST_PROXY=1` so it trusts the proxy's `X-Forwarded-Proto` and
  `X-Forwarded-For` (the proxy must overwrite those headers). With an https base URL it sends HSTS and `Secure`
  cookies. Caddy example:

  ```
  surveys.example.org {
    reverse_proxy 127.0.0.1:8787
  }
  ```
  nginx: `proxy_set_header X-Forwarded-Proto $scheme; proxy_set_header X-Forwarded-For $remote_addr;`

  `WEXMIRA_ALLOW_HTTP=1` lifts the rule (only on a trusted private network).
* **Wexmira to the mail server**: TLS is required (`email.requireTls`): port 465 (implicit TLS) or 587 with
  STARTTLS. Only test servers on localhost are exempt.
* **Wexmira to the database**: PostgreSQL `?sslmode=verify-full` (or `require`), CockroachDB
  `?sslmode=verify-full`, MySQL/MariaDB `?ssl=true`, SQL Server `encrypt=true` in `WEXMIRA_DB_URL`
  (see [`../DATABASES.md`](../DATABASES.md)).

## Encryption at rest

* Disk or volume encryption for the server, the database server and backup storage (BitLocker, LUKS, cloud
  volume encryption).
* `WEXMIRA_SECRET` (16+ characters, random): encrypts mail credentials, secret settings, two-factor secrets,
  backups and (with `privacy.encryptAnswers`) answers to special-category or all personal questions.
  `WEXMIRA_PEPPER` (16+ characters): keys the email hashes and pseudonyms; keep it outside the database.
  Store both in a secret manager or password vault, **not** in the database or in git. Losing the secret loses
  what it encrypted.
* **Rotation**: stop the server and MCP clients, back up, run
  `WEXMIRA_SECRET=<old> WEXMIRA_NEW_SECRET=<new> npm run secrets:rotate`, then start everything with the new
  secret. Encrypted backup files keep the old key until they rotate out.

## Accounts and access

* Turn on *Admins must use two-factor sign-in* (Admin › Security); everyone should set it up (Account page).
* Give viewers redacted access (the default) and personal-data access only to people who need it; mark a
  privacy officer; use per-survey access lists in larger teams.
* API keys and MCP tokens: the lowest role that works, an expiry date, survey scopes, and *redacted* personal
  data unless an agent truly needs more. Revoke unused tokens.
* Review users and tokens every `[quarter]`; check the alerts on Privacy › Checklist.

## The server

* Keep Node.js and the OS patched; run Wexmira as an unprivileged user; firewall everything except the proxy.
* Keep `exports/` and `backups/` on the encrypted disk; exports expire after `privacy.exportsHours`.
* Copy encrypted backups off-site to a processor you have a contract with; test a restore every `[quarter]`.
* `npm run audit:verify` regularly (or Privacy › Records › *Verify hash chain*).
* Don't add third-party scripts, analytics or fonts to respondent pages; the content security policy blocks
  them by default.
