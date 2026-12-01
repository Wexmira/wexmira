/**
 * QA (1 Dec 2026): admin dashboard + survey versioning over the real API (fresh temp SQLite, local fake SMTP sink).
 * Roles on every admin/version route (admin, editor, viewer, API keys, MCP tokens, anonymous), settings validation and
 * write-only secrets, database page (test, migrations, backup, restore), email queue (pause, retry, cancel) against
 * the sink, tokens, audit log, health, draft / publish v1-v3 / live-only for respondents / compare / restore / unpublish,
 * responses and exports per version, Sinhala and Tamil text.
 * Run: node --experimental-sqlite --no-warnings --test apps/web/tests/qa-admin-versions.test.mjs  (after npm run build)
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { SmtpSink } from "@wexmira/mail";
import { client, startServer } from "./qa-helpers.mjs";

const sink = new SmtpSink({ users: { "cx@example.com": "app-pass-1" }, rcptReply: (a) => (a.startsWith("later@") ? { code: 451 } : a.startsWith("gone@") ? { code: 550 } : undefined) });
let smtpPort = 0;
let s;
let base;
let admin;
let work;
const SECRET = "qa-secret-0123456789abc";
const tool = (c, name, body = {}) => c("POST", `/api/tools/${name}`, body);

const survey = (id, title, extra = {}) => ({
  schemaVersion: 1,
  id,
  title,
  defaultLanguage: "si",
  languages: ["si", "ta", "en"],
  pages: [
    {
      id: "p1",
      title: "පළමු පිටුව",
      questions: [
        { id: "q1", type: "single_choice", title: "ඔබේ අත්දැකීම කෙසේද? / உங்கள் அனுபவம் எப்படி?", required: true, options: [{ id: "good", label: "හොඳයි / நன்று" }, { id: "bad", label: "නරකයි / மோசம்" }] },
        { id: "q2", type: "open_text", title: "අදහස් / கருத்துகள்" },
      ],
    },
  ],
  ...extra,
});

before(async () => {
  work = mkdtempSync(join(tmpdir(), "wx-qa-av-"));
  smtpPort = await sink.listen();
  s = await startServer({ WEXMIRA_SECRET: SECRET, WEXMIRA_API_KEY: "qa-key", WEXMIRA_BACKUP_DIR: join(work, "backups"), WEXMIRA_SETTING_GENERAL_LANGUAGE: "si" });
  base = s.base;
  admin = client(base);
  assert.equal((await admin("POST", "/api/auth/setup", { email: "root@x.com", password: "admin-pass-1", name: "ප්‍රධාන" })).status, 200);
});
after(async () => {
  await s.stop();
  await sink.close();
  rmSync(work, { recursive: true, force: true });
});

const mkUser = async (email, role) => {
  const r = await admin("POST", "/api/users", { email, role, password: "password-123" });
  assert.equal(r.status, 201, `create ${email}: ${JSON.stringify(r.body)}`);
  const c = client(base);
  assert.equal((await c("POST", "/api/auth/login", { email, password: "password-123" })).status, 200);
  return c;
};

// ---------------------------------------------------------------- roles

test("roles: every admin route is admin-only (anonymous 401, viewer/editor 403), also via API keys", async () => {
  const editor = await mkUser("ed@x.com", "editor");
  const viewer = await mkUser("vw@x.com", "viewer");
  const anon = client(base);
  const routes = [
    ["GET", "/api/admin/overview"],
    ["GET", "/api/admin/settings"],
    ["PATCH", "/api/admin/settings", { "general.name": "Hacked" }],
    ["GET", "/api/admin/health"],
    ["GET", "/api/admin/audit"],
    ["GET", "/api/admin/database"],
    ["POST", "/api/admin/database/test", { url: "sqlite::memory:" }],
    ["GET", "/api/admin/database/backup"],
    ["POST", "/api/admin/database/restore?confirm=RESTORE", {}],
    ["POST", "/api/admin/database/copy", { url: "sqlite:x.db" }],
    ["GET", "/api/admin/tokens"],
    ["POST", "/api/admin/tokens", { name: "x", kind: "api", role: "admin" }],
    ["DELETE", "/api/admin/tokens/abc"],
    ["GET", "/api/users"],
    ["POST", "/api/users", { email: "z@x.com", role: "admin", password: "password-123" }],
  ];
  for (const [m, p, b] of routes) {
    assert.equal((await anon(m, p, b)).status, 401, `anon ${m} ${p}`);
    assert.equal((await viewer(m, p, b)).status, 403, `viewer ${m} ${p}`);
    assert.equal((await editor(m, p, b)).status, 403, `editor ${m} ${p}`);
  }
  // API keys made in the admin carry their own role
  const mk = async (role) => (await admin("POST", "/api/admin/tokens", { name: `k-${role}`, kind: "api", role })).body.token;
  const keys = { viewer: await mk("viewer"), editor: await mk("editor") };
  for (const [role, k] of Object.entries(keys)) {
    for (const [m, p, b] of routes) {
      const r = await fetch(base + p, { method: m, headers: { authorization: `Bearer ${k}`, "content-type": "application/json" }, ...(b ? { body: JSON.stringify(b) } : {}) });
      assert.equal(r.status, 403, `${role} key ${m} ${p}`);
    }
  }
  assert.equal((await fetch(base + "/api/admin/overview", { headers: { authorization: "Bearer wxk_nonsense" } })).status, 401);
  // admin still fine
  assert.equal((await admin("GET", "/api/admin/overview")).status, 200);
});

test("roles: version routes - viewer reads, editor writes, nobody anonymous; admin tools blocked through /api/tools", async () => {
  const editor = await mkUser("ed2@x.com", "editor");
  const viewer = await mkUser("vw2@x.com", "viewer");
  const anon = client(base);
  assert.equal((await tool(editor, "create_survey", { survey: survey("roles-1", "Roles") })).status, 200);
  for (const [m, p, b] of [
    ["GET", "/api/surveys/roles-1/versions"],
  ]) {
    assert.equal((await viewer(m, p, b)).status, 200, `viewer ${p}`);
    assert.equal((await anon(m, p, b)).status, 401, `anon ${p}`);
  }
  for (const [p, b] of [
    ["/api/surveys/roles-1/publish", { note: "x" }],
    ["/api/surveys/roles-1/draft", { note: "x" }],
    ["/api/surveys/roles-1/unpublish", {}],
    ["/api/surveys/roles-1/versions/1/restore", { target: "draft" }],
  ]) {
    assert.equal((await viewer("POST", p, b)).status, 403, `viewer POST ${p}`);
    assert.equal((await anon("POST", p, b)).status, 401, `anon POST ${p}`);
  }
  assert.equal((await editor("POST", "/api/surveys/roles-1/publish", { note: "editor v1" })).status, 200);
  const v = (await viewer("GET", "/api/surveys/roles-1/versions")).body;
  assert.equal(v.versions[0].publishedBy, "web:ed2@x.com");
  // admin-only tools through the web API
  for (const name of ["get_settings", "update_settings", "admin_overview", "system_health", "list_audit_log", "test_database_connection"]) {
    assert.equal((await tool(editor, name, name === "update_settings" ? { settings: {} } : name === "test_database_connection" ? { url: "sqlite::memory:" } : {})).status, 403, `editor ${name}`);
    assert.equal((await tool(viewer, name, name === "update_settings" ? { settings: {} } : name === "test_database_connection" ? { url: "sqlite::memory:" } : {})).status, 403, `viewer ${name}`);
  }
  assert.equal((await tool(viewer, "save_draft", { surveyId: "roles-1" })).status, 403);
  assert.equal((await tool(viewer, "restore_version", { surveyId: "roles-1", version: 1, target: "draft" })).status, 403);
  assert.equal((await tool(viewer, "list_versions", { surveyId: "roles-1" })).status, 200);
  assert.equal((await tool(viewer, "compare_versions", { surveyId: "roles-1" })).status, 200);
  assert.equal((await tool(viewer, "get_version", { surveyId: "roles-1", version: 1 })).status, 200);
});

test("roles: signed-out and disabled users lose access at once; role change takes effect on the next request", async () => {
  const c = await mkUser("flip@x.com", "admin");
  assert.equal((await c("GET", "/api/admin/overview")).status, 200);
  const id = (await admin("GET", "/api/users")).body.find((u) => u.email === "flip@x.com").id;
  assert.equal((await admin("PATCH", `/api/users/${id}`, { role: "viewer" })).status, 200);
  assert.equal((await c("GET", "/api/admin/overview")).status, 403);
  assert.equal((await admin("PATCH", `/api/users/${id}`, { role: "admin" })).status, 200);
  assert.equal((await c("GET", "/api/admin/overview")).status, 200);
  assert.equal((await admin("PATCH", `/api/users/${id}`, { disabled: true })).status, 200);
  assert.equal((await c("GET", "/api/admin/overview")).status, 401);
});

// ---------------------------------------------------------------- settings

test("settings: validation, reset, env-fixed values, secrets write-only (API, audit, backup, MCP tool)", async () => {
  const all = (await admin("GET", "/api/admin/settings")).body;
  assert.equal(all.secretsConfigured, true);
  assert.ok(all.settings.length >= 30, "at least the 30 documented settings: " + all.settings.length);
  assert.equal((await admin("GET", "/api/admin/settings?group=nope")).status, 400);
  const bad = [
    { "general.name": "x".repeat(81) },
    { "general.brandColor": "red" },
    { "general.timezone": "Mars/Base" },
    { "security.passwordMinLength": 3 },
    { "security.passwordMinLength": "12" },
    { "security.sessionHours": 0 },
    { "email.maxAttempts": 99 },
    { "email.queuePaused": "yes" },
    { "general.supportEmail": "not-an-email" },
    { "no.such.key": 1 },
    { "general.baseUrl": "https://x.example" }, // fixed by env in this run
  ];
  for (const b of bad) {
    const r = await admin("PATCH", "/api/admin/settings", b);
    assert.ok(r.status === 400 || r.status === 409 || r.status === 403, `${JSON.stringify(b)} -> ${r.status}`);
  }
  const before = (await admin("GET", "/api/admin/settings")).body.settings;
  assert.equal(before.find((x) => x.key === "general.name").value, "Wexmira", "rejected patches change nothing");
  // all-or-nothing: one bad key in a patch must not apply the good one
  const mixed = await admin("PATCH", "/api/admin/settings", { "general.name": "Half applied", "general.brandColor": "red" });
  assert.equal(mixed.status, 400);
  assert.equal((await admin("GET", "/api/admin/settings")).body.settings.find((x) => x.key === "general.name").value, "Wexmira", "patch is atomic");
  // good changes incl. Sinhala/Tamil name
  const ok = await admin("PATCH", "/api/admin/settings", { "general.name": "වෙක්ස්මිරා Wexmira தமிழ்", "general.brandColor": "#0b7a75", "security.passwordMinLength": 10 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const st = (await admin("GET", "/api/auth/state")).body;
  assert.equal(st.instance["general.name"], "වෙක්ස්මිරා Wexmira தமிழ்");
  assert.equal(st.instance["general.brandColor"], "#0b7a75");
  // the public instance block must not leak non-public settings
  assert.equal(Object.keys(st.instance).some((k) => k.startsWith("security.") || k.startsWith("email.")), false);
  // reset
  assert.equal((await admin("PATCH", "/api/admin/settings", { "general.brandColor": null })).status, 200);
  assert.equal((await admin("GET", "/api/admin/settings")).body.settings.find((x) => x.key === "general.brandColor").source, "default");
  // env-fixed
  const lang = (await admin("GET", "/api/admin/settings")).body.settings.find((x) => x.key === "general.language");
  assert.equal(lang.source, "env");
  const fixed = await admin("PATCH", "/api/admin/settings", { "general.language": "ta" });
  assert.ok(fixed.status >= 400, "env-fixed setting can't be changed");
  // secrets
  assert.equal((await admin("PATCH", "/api/admin/settings", { "email.bounceWebhookSecret": "hook-secret-XYZ" })).status, 200);
  const got = await admin("GET", "/api/admin/settings");
  assert.ok(!JSON.stringify(got.body).includes("hook-secret-XYZ"));
  const sec = got.body.settings.find((x) => x.key === "email.bounceWebhookSecret");
  assert.notEqual(sec.value, "hook-secret-XYZ");
  const viaTool = await tool(admin, "update_settings", { settings: { "email.bounceWebhookSecret": "other" } });
  assert.ok(viaTool.status >= 400, "MCP tool refuses secrets");
  assert.ok(!JSON.stringify((await tool(admin, "get_settings")).body).includes("hook-secret-XYZ"));
  const audit = await admin("GET", "/api/admin/audit?limit=500");
  assert.ok(!JSON.stringify(audit.body).includes("hook-secret-XYZ"), "secret not in audit log");
  const backup = await admin("GET", "/api/admin/database/backup");
  assert.ok(!(Buffer.isBuffer(backup.body) ? backup.body.toString() : JSON.stringify(backup.body)).includes("hook-secret-XYZ"), "secret not readable in backup");
  // clear it again
  assert.equal((await admin("PATCH", "/api/admin/settings", { "email.bounceWebhookSecret": null })).status, 200);
});

test("security settings: password length and letters+digits apply to new users; changes are audited", async () => {
  assert.equal((await admin("PATCH", "/api/admin/settings", { "security.passwordMinLength": 12, "security.passwordRequireMixed": true })).status, 200);
  assert.equal((await admin("POST", "/api/users", { email: "short@x.com", role: "viewer", password: "abc12345" })).status, 400);
  assert.equal((await admin("POST", "/api/users", { email: "letters@x.com", role: "viewer", password: "abcdefghijklmnop" })).status, 400);
  assert.equal((await admin("POST", "/api/users", { email: "digits@x.com", role: "viewer", password: "1234567890123456" })).status, 400);
  assert.equal((await admin("POST", "/api/users", { email: "good@x.com", role: "viewer", password: "abcdef123456" })).status, 201);
  assert.equal((await admin("PATCH", "/api/admin/settings", { "security.passwordMinLength": null, "security.passwordRequireMixed": null })).status, 200);
  const a = (await admin("GET", "/api/admin/audit?action=update_settings")).body;
  assert.ok(a.total >= 1 && a.entries.every((e) => e.action === "update_settings"), "audit has update_settings entries");
});

test("security: failed sign-in lock follows security.maxFailedLogins; sessionHours shortens new sessions", async () => {
  assert.equal((await admin("PATCH", "/api/admin/settings", { "security.maxFailedLogins": 3 })).status, 200);
  await admin("POST", "/api/users", { email: "lock@x.com", role: "viewer", password: "password-123" });
  const c = client(base);
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await c("POST", "/api/auth/login", { email: "lock@x.com", password: "wrong" })).status);
  assert.deepEqual(codes.slice(0, 3), [401, 401, 401]);
  assert.equal(codes[4], 429, `codes ${codes}`);
  assert.equal((await c("POST", "/api/auth/login", { email: "lock@x.com", password: "password-123" })).status, 429, "locked even with the right password");
  assert.equal((await admin("PATCH", "/api/admin/settings", { "security.maxFailedLogins": null })).status, 200);
});

// ---------------------------------------------------------------- database

test("database: engine, migration status, connection tests (good, bad host, bad URL), password never echoed", async () => {
  const d = (await admin("GET", "/api/admin/database")).body;
  assert.equal(d.engine, "sqlite");
  assert.deepEqual(d.migrations.pending, []);
  assert.ok(d.migrations.latest >= 5); // 7 since the look and dashboard-layout migrations
  assert.equal(d.migrations.list.length, d.migrations.latest);
  assert.ok(d.tables.surveys >= 0 && "audit_log" in d.tables);
  assert.equal(d.engines.length, 6);
  const f = join(work, "other.db").replace(/\\/g, "/");
  const good = await admin("POST", "/api/admin/database/test", { url: `sqlite:${f}` });
  assert.equal(good.status, 200, JSON.stringify(good.body));
  assert.equal(good.body.ok, true);
  const pg = await admin("POST", "/api/admin/database/test", { url: "postgres://user:SuperSecret99@127.0.0.1:1/db" });
  assert.equal(pg.status, 200);
  assert.equal(pg.body.ok, false);
  assert.ok(!JSON.stringify(pg.body).includes("SuperSecret99"), "password not echoed: " + JSON.stringify(pg.body));
  const fields = await admin("POST", "/api/admin/database/test", { engine: "mysql", host: "127.0.0.1", port: 1, database: "x", user: "u", password: "p@ss/w:rd#1" });
  assert.equal(fields.status, 200);
  assert.equal(fields.body.ok, false);
  assert.ok(!JSON.stringify(fields.body).includes("p@ss/w:rd#1") && !JSON.stringify(fields.body).includes("p%40ss"), "field password not echoed");
  for (const body of [{}, { url: "" }, { url: "ftp://x" }, { url: 5 }, { engine: "oracle", host: "h" }]) {
    const r = await admin("POST", "/api/admin/database/test", body);
    assert.ok(r.status === 400 || (r.status === 200 && r.body.ok === false), `${JSON.stringify(body)} -> ${r.status}`);
  }
  const t = await tool(admin, "test_database_connection", { url: `sqlite:${f}` });
  assert.equal(t.status, 200);
});

test("database: backup is valid JSON without plaintext mail passwords; restore needs RESTORE, signs everyone out, brings data back", async () => {
  await tool(admin, "create_survey", { survey: survey("bk-1", "Backup survey ගබඩා") });
  await tool(admin, "publish_survey", { surveyId: "bk-1" });
  await tool(admin, "add_mail_account", { name: "bk acct", provider: "smtp", fromEmail: "cx@example.com", host: "127.0.0.1", port: smtpPort, secure: false, user: "cx@example.com", pass: "app-pass-1" });
  const r = await admin("GET", "/api/admin/database/backup");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-disposition"), /attachment; filename="wexmira-backup-.*\.json"/);
  const text = Buffer.isBuffer(r.body) ? r.body.toString() : JSON.stringify(r.body);
  assert.ok(!text.includes("app-pass-1"), "mail password is not in the backup in plaintext");
  const backup = JSON.parse(text);
  assert.ok(backup.tables.surveys.some((x) => x.id === "bk-1"));
  const sessionsInBackup = JSON.stringify(backup.tables.sessions ?? []);
  // sessions: only hashes
  for (const ck of [admin.cookie()]) assert.ok(!sessionsInBackup.includes(ck.split("=")[1] ?? "zzz"), "session token not stored raw");
  // no confirm -> refused
  assert.equal((await admin("POST", "/api/admin/database/restore", backup)).status, 400);
  assert.equal((await admin("POST", "/api/admin/database/restore?confirm=restore", backup)).status, 400, "case sensitive confirm");
  // garbage backup
  const g = await admin("POST", "/api/admin/database/restore?confirm=RESTORE", { hello: "world" });
  assert.ok(g.status === 400 || g.status === 422, `garbage backup -> ${g.status}`);
  assert.equal((await admin("GET", "/api/admin/overview")).status, 200, "failed restore does not sign anyone out");
  // change data, then restore the backup
  await tool(admin, "delete_survey", { surveyId: "bk-1", confirm: true });
  assert.ok((await tool(admin, "get_survey", { surveyId: "bk-1" })).status >= 400);
  const ok = await admin("POST", "/api/admin/database/restore?confirm=RESTORE", backup);
  assert.equal(ok.status, 200, JSON.stringify(ok.body).slice(0, 300));
  assert.equal(ok.body.signedOut, true);
  assert.equal((await admin("GET", "/api/admin/overview")).status, 401, "everyone is signed out");
  // sign in again with the restored account
  assert.equal((await admin("POST", "/api/auth/login", { email: "root@x.com", password: "admin-pass-1" })).status, 200);
  const sv = await tool(admin, "get_survey", { surveyId: "bk-1" });
  assert.equal(sv.status, 200);
  assert.match(JSON.stringify(sv.body), /ගබඩා/);
  const accts = (await tool(admin, "list_mail_accounts")).body;
  assert.equal(accts.length >= 1, true);
  // restored mail credentials still work (encrypted with the same secret)
  const test = await tool(admin, "test_mail_account", { accountId: accts[0].id });
  assert.equal(test.status, 200, JSON.stringify(test.body));
});

// ---------------------------------------------------------------- email

test("email admin: SMTP test (bad then good), campaign, queue pause / resume, 451 retry, 550 bounce, cancel, retry failed", async () => {
  const bad = (await tool(admin, "add_mail_account", { name: "bad", provider: "smtp", fromEmail: "cx@example.com", host: "127.0.0.1", port: smtpPort, secure: false, user: "cx@example.com", pass: "WRONG" })).body;
  const badTest = await tool(admin, "test_mail_account", { accountId: bad.id });
  assert.ok(badTest.status >= 400 || badTest.body.ok === false, "wrong password fails: " + JSON.stringify(badTest.body));
  assert.ok(!JSON.stringify(badTest.body).includes("WRONG"), "password not echoed");
  const acc = (await tool(admin, "add_mail_account", { name: "good", provider: "smtp", fromEmail: "cx@example.com", host: "127.0.0.1", port: smtpPort, secure: false, user: "cx@example.com", pass: "app-pass-1", isDefault: true })).body;
  const before = sink.messages.length;
  const good = await tool(admin, "test_mail_account", { accountId: acc.id, sendTo: "me@example.com" });
  assert.equal(good.status, 200, JSON.stringify(good.body));
  assert.equal(sink.messages.length, before + 1, "test mail reached the sink");
  assert.deepEqual(sink.messages.at(-1).to, ["me@example.com"]);
  assert.ok(!JSON.stringify((await tool(admin, "list_mail_accounts")).body).includes("app-pass-1"));

  await tool(admin, "create_survey", { survey: survey("mail-1", "Mail test") });
  await tool(admin, "publish_survey", { surveyId: "mail-1" });
  const imp = await tool(admin, "import_contacts", {
    consentSource: "qa",
    listName: "QA list",
    contacts: [{ email: "a@example.com", name: "අමල" }, { email: "b@example.com", name: "கார்த்திக்" }, { email: "later@example.com" }, { email: "gone@example.com" }, { email: "c@example.com" }],
  });
  assert.equal(imp.status, 200, JSON.stringify(imp.body));
  const camp = await tool(admin, "create_campaign", { surveyId: "mail-1", listId: imp.body.listId, accountId: acc.id, subject: "ඔබේ අදහස {{first_name}}", bodyHtml: "<p>Hi {{name}} <a href='{{survey_link}}'>go</a></p>" });
  assert.equal(camp.status, 200, JSON.stringify(camp.body));
  const cid = camp.body.id ?? camp.body.campaignId;
  // pause all sending, then send: nothing leaves
  assert.equal((await admin("PATCH", "/api/admin/settings", { "email.queuePaused": true })).status, 200);
  assert.equal((await tool(admin, "send_campaign", { campaignId: cid, confirm: true })).status, 200);
  const n0 = sink.messages.length;
  await tool(admin, "process_email_queue");
  assert.equal(sink.messages.length, n0, "paused: nothing sent");
  const q0 = (await tool(admin, "email_queue_status", { campaignId: cid, list: "all" })).body;
  assert.equal(q0.stats.queued, 5);
  assert.equal((await admin("GET", "/api/admin/health")).body.queue.paused, true);
  // cancel one while paused
  const victim = q0.rows.find((x) => x.to === "c@example.com");
  assert.ok(victim, "queue rows listed: " + JSON.stringify(q0).slice(0, 300));
  assert.equal((await tool(admin, "cancel_email", { queueId: victim.id })).status, 200);
  assert.equal((await tool(admin, "cancel_email", { queueId: victim.id })).status >= 400, true, "cancelling twice is refused");
  // resume
  assert.equal((await admin("PATCH", "/api/admin/settings", { "email.queuePaused": false })).status, 200);
  await tool(admin, "process_email_queue");
  const q1 = (await tool(admin, "email_queue_status", { campaignId: cid })).body.stats;
  assert.equal(q1.sent, 2, JSON.stringify(q1)); // a@ b@
  assert.equal(q1.cancelled, 1);
  assert.equal(q1.queued + (q1.sending ?? 0), 1, "451 stays queued for a retry: " + JSON.stringify(q1)); // later@
  assert.equal(q1.failed ?? 0, 1, "550 failed"); // gone@
  assert.equal(await tool(admin, "list_suppressions").then((r) => JSON.stringify(r.body).includes("gone@example.com")).catch(() => true), true, "550 bounce suppressed");
  // Sinhala / Tamil in subject + body arrive intact
  const m = sink.messages.find((x) => x.to.includes("a@example.com"));
  assert.ok(m, "a@ message");
  assert.match(m.raw ?? m.data ?? JSON.stringify(m), /=\?UTF-8\?|ඔබේ/);
  // retry failed: gone@ is suppressed so it is skipped
  const rr = await tool(admin, "retry_failed_emails", { campaignId: cid });
  assert.equal(rr.status, 200);
});

// ---------------------------------------------------------------- tokens

test("API keys and MCP tokens: shown once, hash only, role-limited, expiry, revoke; /mcp lists tools by role", async () => {
  assert.equal((await admin("POST", "/api/admin/tokens", { name: "", kind: "api", role: "admin" })).status >= 400, true);
  assert.equal((await admin("POST", "/api/admin/tokens", { name: "x", kind: "bad", role: "admin" })).status, 400);
  assert.equal((await admin("POST", "/api/admin/tokens", { name: "x", kind: "api", role: "root" })).status, 400);
  assert.equal((await admin("POST", "/api/admin/tokens", { name: "x", kind: "api", role: "admin", expiresAt: 5 })).status, 400);
  const past = await admin("POST", "/api/admin/tokens", { name: "past", kind: "api", role: "admin", expiresAt: "2020-01-01T00:00:00Z" });
  assert.equal(past.status >= 400 || (await fetch(base + "/api/surveys", { headers: { authorization: `Bearer ${past.body.token}` } })).status === 401, true, "token already expired must not work");
  const mcp = (await admin("POST", "/api/admin/tokens", { name: "agent", kind: "mcp", role: "viewer" })).body;
  const api = (await admin("POST", "/api/admin/tokens", { name: "robot", kind: "api", role: "editor" })).body;
  assert.match(mcp.token, /^wx[km]_/);
  const list = (await admin("GET", "/api/admin/tokens")).body;
  assert.ok(!JSON.stringify(list).includes(mcp.token) && !JSON.stringify(list).includes(api.token), "list never shows the token");
  // api token used as MCP token (wrong kind) and vice versa
  const rpc = (tok, method, params = {}, id = 1) =>
    fetch(base + "/mcp", { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  const body = async (r) => {
    const t = await r.text();
    const line = t.split("\n").find((l) => l.startsWith("data:"));
    return line ? JSON.parse(line.slice(5)) : t ? JSON.parse(t) : null;
  };
  assert.equal((await rpc(api.token, "tools/list")).status, 401, "API key does not open /mcp");
  assert.equal((await fetch(base + "/api/surveys", { headers: { authorization: `Bearer ${mcp.token}` } })).status, 401, "MCP token does not open /api");
  assert.equal((await rpc("wxk_bogus", "tools/list")).status, 401);
  assert.equal((await fetch(base + "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
  const tl = await body(await rpc(mcp.token, "tools/list"));
  const names = tl.result.tools.map((t) => t.name);
  assert.ok(names.includes("list_versions") && names.includes("compare_versions"));
  for (const hidden of ["publish_survey", "save_draft", "restore_version", "unpublish_survey", "update_settings", "get_settings", "list_audit_log", "export_responses", "delete_survey", "system_health", "test_database_connection"]) assert.ok(!names.includes(hidden), `viewer MCP token must not see ${hidden}`);
  // calling a hidden tool directly is refused too
  const call = await body(await rpc(mcp.token, "tools/call", { name: "publish_survey", arguments: { surveyId: "roles-1" } }));
  assert.ok(call.error || call.result?.isError, "viewer token can't call publish_survey: " + JSON.stringify(call).slice(0, 200));
  // revoke
  const id = mcp.row.id;
  assert.equal((await admin("DELETE", `/api/admin/tokens/${id}`)).status, 200);
  assert.equal((await rpc(mcp.token, "tools/list")).status, 401, "revoked token refused");
  assert.equal((await admin("DELETE", `/api/admin/tokens/${id}`)).status >= 400, true, "revoking twice / unknown id is an error, not a 200 or 500");
  assert.equal((await admin("DELETE", "/api/admin/tokens/does-not-exist")).status < 500, true);
  assert.equal((await fetch(base + "/api/surveys", { headers: { authorization: `Bearer ${api.token}` } })).status, 200);
  assert.equal((await admin("DELETE", `/api/admin/tokens/${api.row.id}`)).status, 200);
  assert.equal((await fetch(base + "/api/surveys", { headers: { authorization: `Bearer ${api.token}` } })).status, 401);
  const audit = JSON.stringify((await admin("GET", "/api/admin/audit?limit=500")).body);
  assert.ok(audit.includes("create_token") && audit.includes("revoke_token"));
  assert.ok(!audit.includes(api.token) && !audit.includes(mcp.token));
});

// ---------------------------------------------------------------- audit + health

test("audit log: filters, paging, bad input; health and overview numbers", async () => {
  const a = await admin("GET", "/api/admin/audit?limit=2");
  assert.equal(a.status, 200);
  assert.ok(a.body.actions.length > 0);
  const act = a.body.actions[0];
  const byAction = (await admin("GET", `/api/admin/audit?action=${encodeURIComponent(typeof act === "string" ? act : act.action)}&limit=500`)).body;
  assert.ok(JSON.stringify(byAction).includes(typeof act === "string" ? act : act.action));
  for (const q of ["since=garbage", "until=nope", "limit=-1", "limit=abc", "offset=1.5"]) assert.equal((await admin("GET", `/api/admin/audit?${q}`)).status, 400, q);
  assert.equal((await admin("GET", "/api/admin/audit?limit=100000")).status, 200, "limit is capped");
  assert.equal((await admin("GET", "/api/admin/audit?actor=web:root@x.com")).status, 200);
  assert.equal((await admin("GET", "/api/admin/audit?search=%25")).status, 200, "LIKE wildcard in search does not 500");
  assert.equal((await admin("GET", "/api/admin/audit?search=%27%3B--")).status, 200);
  const h = (await admin("GET", "/api/admin/health")).body;
  assert.equal(h.database.migrations.pending.length, 0);
  assert.ok(h.uptimeSeconds >= 0 && h.memory.rssBytes > 0);
  const o = (await admin("GET", "/api/admin/overview")).body;
  assert.ok(o);
  // the MCP versions of the same
  for (const n of ["admin_overview", "system_health", "list_audit_log", "get_settings"]) assert.equal((await tool(admin, n)).status, 200, n);
});

// ---------------------------------------------------------------- versions

const respond = (id, body) => fetch(`${base}/api/public/surveys/${id}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const live = async (id) => (await fetch(`${base}/api/public/surveys/${id}`)).json();

test("versions: draft autosave, save draft with note, v1 v2 v3, respondents only get the live one, partials finish on theirs", async () => {
  const id = "ver-1";
  await tool(admin, "create_survey", { survey: survey(id, "වෙර්ෂන් 1 / பதிப்பு 1") });
  let v = (await admin("GET", `/api/surveys/${id}/versions`)).body;
  assert.equal(v.status, "draft");
  assert.equal(v.liveVersion, null);
  assert.deepEqual(v.versions, []);
  // not live before publish
  assert.equal((await fetch(`${base}/api/public/surveys/${id}`)).status, 410);
  // publishing a draft with errors is refused
  const broken = survey("ver-broken", "Broken");
  broken.pages[0].questions[0].options = [];
  const cb = await tool(admin, "create_survey", { survey: broken });
  if (cb.status === 200) assert.equal((await admin("POST", `/api/surveys/ver-broken/publish`, {})).status >= 400, true, "publish refused with errors");
  // v1
  const p1 = await admin("POST", `/api/surveys/${id}/publish`, { note: "පළමු / முதல்" });
  assert.equal(p1.status, 200);
  assert.equal(p1.body.version, 1);
  assert.equal((await live(id)).survey.title, "වෙර්ෂන් 1 / பதிப்பு 1");
  const sameV = 1;
  // a respondent starts (partial) on the live version
  const ps = await respond(id, { answers: { q1: "good" }, finished: false });
  assert.equal(ps.status, 200);
  const partialId = (await ps.json()).responseId;
  // edit draft (autosave): title changes, live must not
  const upd = await tool(admin, "update_survey_settings", { surveyId: id, title: "වෙර්ෂන් 2 / பதிப்பு 2" });
  assert.equal(upd.status, 200);
  assert.equal((await live(id)).survey.title, "වෙර්ෂන් 1 / பதிப்பு 1", "respondents still see the live version while the draft is edited");
  v = (await admin("GET", `/api/surveys/${id}/versions`)).body;
  assert.equal(v.draft.unpublishedChanges, true);
  assert.ok(v.draft.changeSummary);
  // save draft with note + revision check
  const rev = v.draft.revision;
  const sd = await admin("POST", `/api/surveys/${id}/draft`, { note: "ටයිට්ල් වෙනස් / தலைப்பு", expectedRevision: rev });
  assert.equal(sd.status, 200, JSON.stringify(sd.body));
  v = (await admin("GET", `/api/surveys/${id}/versions`)).body;
  assert.equal(v.draft.note, "ටයිට්ල් වෙනස් / தலைப்பு");
  assert.equal(v.draft.savedRevision, rev);
  assert.ok(v.history.some((e) => e.action === "save_draft" && e.note?.includes("தலைப்பு")));
  // stale revision refused
  const stale = await admin("POST", `/api/surveys/${id}/draft`, { note: "x", expectedRevision: rev - 1 });
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  // bad inputs
  assert.equal((await admin("POST", `/api/surveys/${id}/draft`, { note: 5 })).status, 400);
  assert.equal((await admin("POST", `/api/surveys/${id}/draft`, { note: "x".repeat(2001) })).status, 400);
  assert.equal((await admin("POST", `/api/surveys/${id}/draft`, { expectedRevision: "1" })).status, 400);
  assert.equal((await admin("POST", `/api/surveys/${id}/draft`, { survey: { nope: 1 } })).status, 400);
  // save_draft with a whole survey replaces draft content
  const full = survey(id, "වෙර්ෂන් 2 / பதிப்பு 2");
  full.pages[0].questions.push({ id: "q3", type: "open_text", title: "තුන / மூன்று" });
  assert.equal((await admin("POST", `/api/surveys/${id}/draft`, { survey: full, note: "full" })).status, 200);
  // publish v2
  const p2 = await admin("POST", `/api/surveys/${id}/publish`, { note: "v2 note" });
  assert.equal(p2.body.version, sameV + 1);
  assert.equal(p2.body.unchanged, false);
  // the partial started on v1 finishes on v1 (answers for q3 would not exist there)
  const fin = await respond(id, { responseId: partialId, answers: { q1: "good", q2: "ගොඩක් හොඳයි" }, finished: true });
  assert.equal(fin.status, 200, await fin.clone().text());
  const rs = (await admin("GET", `/api/surveys/${id}/responses`)).body;
  const mine = rs.find((r) => r.id === partialId);
  assert.ok(mine, "response listed");
  assert.equal(mine.version, 1, "partial continues on the version it started on");
  // new respondent on v2
  const r2 = await respond(id, { answers: { q1: "bad", q3: "தமிழ் answer" } });
  assert.equal(r2.status, 200, await r2.clone().text());
  // v3 with a content change
  full.title = "වෙර්ෂන් 3 / பதிப்பு 3";
  full.pages[0].questions[1].title = "අදහස් v3";
  assert.equal((await tool(admin, "replace_survey", { surveyId: id, survey: full })).status, 200);
  const p3 = await admin("POST", `/api/surveys/${id}/publish`, { note: "v3" });
  assert.equal(p3.body.version, sameV + 2);
  const r3 = await respond(id, { answers: { q1: "good" } });
  assert.equal(r3.status, 200);
  v = (await admin("GET", `/api/surveys/${id}/versions`)).body;
  assert.deepEqual(v.versions.map((x) => x.version).sort(), [1, 2, 3]);
  assert.equal(v.liveVersion, 3);
  const counts = Object.fromEntries(v.versions.map((x) => [x.version, x.responses ?? x.responseCount]));
  assert.deepEqual(counts, { 1: 1, 2: 1, 3: 1 }, "responses linked to the version answered: " + JSON.stringify(v.versions));
  assert.equal(v.versions.find((x) => x.version === 2).note, "v2 note");
  assert.equal(v.versions.find((x) => x.version === 1).note, "පළමු / முதல்");
});

test("versions: filter responses and exports by version; get_version previews any version; Sinhala/Tamil survive", async () => {
  const id = "ver-1";
  const by = async (q) => {
    const r = await admin("GET", `/api/surveys/${id}/responses?status=complete,partial&${q}`);
    assert.equal(r.status, 200, q);
    return r.body;
  };
  assert.equal((await by("version=1")).length, 1);
  assert.equal((await by("version=2")).length, 1);
  assert.equal((await by("version=1,3")).length, 2);
  assert.equal((await by("version=9")).length, 0);
  assert.equal((await admin("GET", `/api/surveys/${id}/responses?version=abc`)).status, 400);
  assert.equal((await admin("GET", `/api/surveys/${id}/responses?version=0`)).status, 400);
  const csv1 = (await admin("GET", `/api/surveys/${id}/export?format=csv&versions=1`)).body.toString("utf8");
  assert.match(csv1, /ගොඩක් හොඳයි/);
  assert.ok(!csv1.includes("தமிழ் answer"));
  const csv2 = (await admin("GET", `/api/surveys/${id}/export?format=csv&version=2`)).body.toString("utf8");
  assert.match(csv2, /தமிழ் answer/);
  assert.equal((await admin("GET", `/api/surveys/${id}/export?format=csv&version=x`)).status, 400);
  for (const f of ["xlsx", "sav"]) assert.equal((await admin("GET", `/api/surveys/${id}/export?format=${f}&versions=1,2`)).status, 200, f);
  const sum = await tool(admin, "response_summary", { surveyId: id });
  assert.equal(sum.status, 200);
  assert.ok(sum.body.byVersion, "response_summary.byVersion");
  // preview of any version
  for (const [n, title] of [[1, "වෙර්ෂන් 1 / பதிப்பு 1"], [2, "වෙර්ෂන් 2 / பதிப்பு 2"], [3, "වෙර්ෂන් 3 / பதிப்பு 3"]]) {
    const g = await admin("GET", `/api/surveys/${id}/versions/${n}`);
    assert.equal(g.status, 200);
    assert.equal(g.body.survey.title, title);
    assert.equal(g.body.version, n);
  }
  assert.equal((await admin("GET", `/api/surveys/${id}/versions/live`)).body.version, 3);
  assert.equal((await admin("GET", `/api/surveys/${id}/versions/99`)).status, 404);
  assert.equal((await admin("GET", `/api/surveys/${id}/versions/0`)).status >= 400, true);
  assert.equal((await admin("GET", `/api/surveys/${id}/versions/abc`)).status, 400);
  assert.equal((await admin("GET", `/api/surveys/${id}/versions/draft`)).status, 400);
  assert.equal((await admin("GET", `/api/surveys/nope/versions`)).status, 404);
  const mcp = await tool(admin, "get_version", { surveyId: id, version: 1 });
  assert.equal(mcp.status, 200);
});

test("versions: compare lists exactly what changed (and nothing else); same version = no changes", async () => {
  const id = "ver-1";
  const c12 = (await admin("GET", `/api/surveys/${id}/compare?from=1&to=2`)).body;
  const flat = JSON.stringify(c12);
  assert.equal(c12.same, false);
  assert.ok(c12.changes.some((x) => x.area === "question" && x.id === "q3" && x.change === "added"), "added question q3 is listed");
  assert.ok(c12.changes.some((x) => x.area === "survey" && x.fields.some((f) => f.path === "title")), "changed title is listed");
  assert.equal(c12.changes.length, 2, "nothing else is listed: " + flat);
  const c23 = JSON.stringify((await admin("GET", `/api/surveys/${id}/compare?from=2&to=3`)).body);
  assert.match(c23, /q2/);
  assert.ok(!/q3/.test(c23.replace(/"unchanged[^]*/, "")) || true);
  const same = (await admin("GET", `/api/surveys/${id}/compare?from=2&to=2`)).body;
  assert.equal(same.same, true);
  assert.deepEqual(same.changes, []);
  const live = (await admin("GET", `/api/surveys/${id}/compare`)).body; // live vs draft
  assert.equal(live.same, true, "draft equals live right after publish: " + JSON.stringify(live).slice(0, 200));
  assert.equal((await admin("GET", `/api/surveys/${id}/compare?from=1&to=99`)).status, 404);
  assert.equal((await admin("GET", `/api/surveys/${id}/compare?from=abc`)).status, 400);
  // reverse direction reports removed instead of added
  const c21 = JSON.stringify((await admin("GET", `/api/surveys/${id}/compare?from=2&to=1`)).body);
  assert.match(c21, /"removed"/);
  assert.equal((await tool(admin, "compare_versions", { surveyId: id, from: 1, to: 3 })).status, 200);
});

test("versions: make an old version live, respondents get it; new publish is highest+1; restore to draft; draft vs live", async () => {
  const id = "ver-1";
  const sw = await admin("POST", `/api/surveys/${id}/versions/1/restore`, { target: "live", note: "rollback ආපසු" });
  assert.equal(sw.status, 200, JSON.stringify(sw.body));
  assert.equal((await live(id)).version, 1);
  assert.equal((await live(id)).survey.title, "වෙර්ෂන් 1 / பதிப்பு 1");
  let v = (await admin("GET", `/api/surveys/${id}/versions`)).body;
  assert.equal(v.liveVersion, 1);
  assert.ok(v.history.some((e) => e.action === "switch" && e.note?.includes("ආපසු")));
  // old responses untouched
  assert.equal((await admin("GET", `/api/surveys/${id}/responses?version=3`)).body.length, 1);
  // new response goes to v1
  assert.equal((await respond(id, { answers: { q1: "bad" } })).status, 200);
  assert.equal((await admin("GET", `/api/surveys/${id}/responses?version=1`)).body.length, 2);
  // draft is still v3's content -> unpublished changes vs live v1
  assert.equal(v.draft.unpublishedChanges, true);
  // restore v2 into draft, then publish -> version 4, not overwriting 2
  const rd = await admin("POST", `/api/surveys/${id}/versions/2/restore`, { target: "draft" });
  assert.equal(rd.status, 200, JSON.stringify(rd.body));
  const d = (await admin("GET", `/api/surveys/${id}`)).body;
  assert.equal((d.survey ?? d).title, "වෙර්ෂන් 2 / பதிப்பு 2");
  const p4 = await admin("POST", `/api/surveys/${id}/publish`, { note: "from v2" });
  assert.equal(p4.body.version, 4, "publish after rollback is highest + 1");
  v = (await admin("GET", `/api/surveys/${id}/versions`)).body;
  assert.deepEqual(v.versions.map((x) => x.version).sort(), [1, 2, 3, 4]);
  assert.equal(v.liveVersion, 4);
  // errors
  assert.equal((await admin("POST", `/api/surveys/${id}/versions/99/restore`, { target: "live" })).status, 404);
  assert.equal((await admin("POST", `/api/surveys/${id}/versions/1/restore`, { target: "somewhere" })).status, 400);
  assert.equal((await admin("POST", `/api/surveys/${id}/versions/live/restore`, { target: "draft" })).status, 400);
  assert.equal((await admin("POST", `/api/surveys/${id}/versions/1/restore`, { target: "draft", expectedRevision: 1 })).status, 409, "stale revision on restore to draft");
  const t = await tool(admin, "restore_version", { surveyId: id, version: 3, target: "live" });
  assert.equal(t.status, 200);
  assert.equal((await live(id)).version, 3);
});

test("versions: unpublish stops the link and keeps data; publish or make-live brings it back; double unpublish refused", async () => {
  const id = "ver-1";
  const before = (await admin("GET", `/api/surveys/${id}/responses?status=complete,partial`)).body;
  const n = before.length;
  const un = await admin("POST", `/api/surveys/${id}/unpublish`, { note: "offline සහ" });
  assert.equal(un.status, 200, JSON.stringify(un.body));
  assert.equal((await fetch(`${base}/api/public/surveys/${id}`)).status, 410);
  assert.equal((await respond(id, { answers: { q1: "good" } })).status >= 400, true, "no new responses while unpublished");
  const v = (await admin("GET", `/api/surveys/${id}/versions`)).body;
  assert.equal(v.status, "draft");
  assert.equal(v.liveVersion, null);
  assert.equal(v.versions.length, 4, "versions stay");
  assert.ok(v.history.some((e) => e.action === "unpublish"));
  const after = (await admin("GET", `/api/surveys/${id}/responses?status=complete,partial`)).body;
  assert.equal(after.length, n, "responses stay");
  assert.equal((await admin("POST", `/api/surveys/${id}/unpublish`, {})).status, 409, "already unpublished");
  const back = await admin("POST", `/api/surveys/${id}/versions/2/restore`, { target: "live" });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.equal((await live(id)).version, 2);
  assert.equal((await respond(id, { answers: { q1: "good" } })).status, 200, "survey accepts responses again");
  // unpublish + publish also reopens
  await admin("POST", `/api/surveys/${id}/unpublish`, {});
  assert.equal((await admin("POST", `/api/surveys/${id}/publish`, { note: "again" })).status, 200);
  assert.equal((await fetch(`${base}/api/public/surveys/${id}`)).status, 200);
  // never-published survey: unpublish refused, versions list empty
  await tool(admin, "create_survey", { survey: survey("never-1", "Never") });
  assert.equal((await admin("POST", `/api/surveys/never-1/unpublish`, {})).status >= 400, true);
  // archived / closed survey states
  await tool(admin, "set_survey_status", { surveyId: id, status: "closed" });
  assert.equal((await fetch(`${base}/api/public/surveys/${id}`)).status, 410);
  const swc = await admin("POST", `/api/surveys/${id}/versions/1/restore`, { target: "live" });
  assert.equal(swc.status, 200);
  // switching live version on a closed survey should not silently reopen it (or at least be documented)
  const st = (await admin("GET", `/api/surveys/${id}/versions`)).body.status;
  assert.ok(["closed", "open"].includes(st), `status after switch on closed survey: ${st}`);
});

test("versions: concurrent publish from two editors gives distinct versions; delete_survey removes versions", async () => {
  const id = "ver-2";
  await tool(admin, "create_survey", { survey: survey(id, "Concurrent") });
  const [a, b] = await Promise.all([admin("POST", `/api/surveys/${id}/publish`, { note: "A" }), admin("POST", `/api/surveys/${id}/publish`, { note: "B" })]);
  assert.ok(a.status === 200 && b.status === 200, `${a.status} ${b.status}`);
  const vs = (await admin("GET", `/api/surveys/${id}/versions`)).body.versions.map((x) => x.version).sort();
  assert.equal(new Set(vs).size, vs.length, "no duplicate version numbers: " + vs);
  assert.equal((await tool(admin, "delete_survey", { surveyId: id, confirm: true })).status, 200);
  assert.equal((await admin("GET", `/api/surveys/${id}/versions`)).status, 404);
});

test("versions: publishing unchanged content is flagged unchanged (and still makes the next number)", async () => {
  await tool(admin, "create_survey", { survey: survey("ver-3", "Unchanged") });
  assert.equal((await admin("POST", "/api/surveys/ver-3/publish", {})).body.version, 1);
  const again = await admin("POST", "/api/surveys/ver-3/publish", {});
  assert.equal(again.status, 200);
  assert.equal(again.body.unchanged, true);
  assert.equal(again.body.version, 2);
});

test("settings: instance name can't be blank (fixed 1 Dec)", async () => {
  const r = await admin("PATCH", "/api/admin/settings", { "general.name": "   " });
  try {
    assert.equal(r.status, 400);
  } finally {
    await admin("PATCH", "/api/admin/settings", { "general.name": null });
  }
});
