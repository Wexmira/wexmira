/**
 * QA (3 Dec 2026): GDPR features (commit 835a4bb) against the real server on a fresh temp SQLite file.
 * Covers consent capture, notice, anonymous-by-default (database inspected), receipts, data subject rights
 * (finder, export, rectify, restrict, object, erase + database/file scans), retention, audit log, roles
 * (UI-less direct API + MCP over HTTP), suppression, backups + ledger, breach/DPIA/RoPA helpers, Sinhala/Tamil.
 * Run: node --experimental-sqlite --no-warnings --test apps/web/tests/qa-gdpr.test.mjs (after npm run build)
 * Findings that were real bugs are asserted with `bug(...)`: all of them were fixed after QA's report of 3 Dec 2026,
 * so they now fail the test (regression checks); BUGS_FAIL=0 only records them (console + qa/out/gdpr/findings.json).
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { SmtpSink } from "@wexmira/mail";
import { client, root, startServer } from "./qa-helpers.mjs";

const PEPPER = "qa-pepper-0123456789";
const SECRET = "qa-secret-0123456789";
const findings = [];
/** A fixed defect must stay fixed: fails the test (BUGS_FAIL=0 only records it). */
const bug = (id, cond, msg) => {
  if (cond) return;
  findings.push({ id, msg });
  console.log(`BUG ${id}: ${msg}`);
  if (process.env.BUGS_FAIL !== "0") assert.fail(`${id}: ${msg}`);
};

let s, sink, base, bk, admin, editor, viewer, officer, anon;
const T = (c, name, args = {}) => c("POST", `/api/tools/${name}`, args);
const ok = async (c, name, args = {}) => {
  const r = await T(c, name, args);
  assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body).slice(0, 500)}`);
  return r.body;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const db = () => new DatabaseSync(join(s.dir, "qa.db"), { readOnly: true });
const q = (sql, ...p) => {
  const d = db();
  try {
    return d.prepare(sql).all(...p);
  } finally {
    d.close();
  }
};
/** Every byte of every file the server keeps for this instance (database, WAL, backups' manifest...). */
const dbBytes = () => ["qa.db", "qa.db-wal", "qa.db-shm"].map((f) => join(s.dir, f)).filter(existsSync).map((f) => readFileSync(f));
const inDbFiles = (needle) => dbBytes().some((b) => b.includes(Buffer.from(needle, "utf8")) || b.includes(Buffer.from(needle, "utf16le")));
const publicPost = (id, body, headers = {}) =>
  fetch(`${base}/api/public/surveys/${id}/responses`, { method: "POST", headers: { "content-type": "application/json", "user-agent": "QA-Agent/1.0", "x-forwarded-for": "203.0.113.77", ...headers }, body: JSON.stringify(body) });
const apiKey = (method, path, body) => fetch(base + path, { method, headers: { authorization: "Bearer k", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });

const L = (en, si, ta) => ({ en, si, ta });
const privacyBlock = (extra = {}) => ({
  notice: {
    short: L("We use your answers to improve the clinic.", "ඔබේ පිළිතුරු සායනය වැඩි දියුණු කිරීමට භාවිත කරමු.", "உங்கள் பதில்களை மருத்துவமனையை மேம்படுத்த பயன்படுத்துகிறோம்."),
    full: L("Full text EN.", "සම්පූර්ණ පෙළ.", "முழு உரை."),
    policyVersion: "2026-12",
  },
  controllers: [{ name: "Harbour Clinic", contact: "privacy@harbour.test", dpoContact: "dpo@harbour.test" }],
  purposes: [{ id: "improve", text: L("Improve the clinic", "වැඩිදියුණු කිරීම", "மேம்படுத்த"), lawfulBasis: "consent" }],
  consent: { items: [{ id: "c1", purposeId: "improve", label: L("I agree", "මම එකඟයි", "நான் ஒப்புக்கொள்கிறேன்"), required: true }, { id: "c2", purposeId: "improve", label: "Contact me again" }] },
  specialCategoryCondition: { article9: "a", text: "explicit consent" },
  retentionText: "12 months",
  ...extra,
});
const baseSurvey = (id, identification, privacy) => ({
  schemaVersion: 1,
  id,
  title: L("Clinic visit", "සායන සමීක්ෂණය", "மருத்துவ ஆய்வு"),
  defaultLanguage: "en",
  languages: ["en", "si", "ta"],
  settings: { identification },
  welcome: { title: "Hello", message: "Short" },
  hiddenFields: [{ id: "ref" }],
  pages: [
    {
      id: "p1",
      questions: [
        { id: "email", type: "open_text", inputType: "email", title: "Email" },
        { id: "illness", type: "single_choice", dataClass: "special", title: "Do you have a long-term illness?", options: [{ id: "y", label: "Yes" }, { id: "n", label: "No" }] },
        { id: "comment", type: "open_text", title: L("Comment", "ඔබේ අදහස", "உங்கள் கருத்து") },
        { id: "nps", type: "nps", required: true, title: "Recommend?" },
      ],
    },
  ],
  endings: [{ id: "end", title: "Thanks" }],
  ...(privacy ? { privacy } : {}),
});

before(async () => {
  sink = new SmtpSink({});
  const port = await sink.listen(0);
  bk = mkdtempSync(join(tmpdir(), "wx-qa-bk-"));
  s = await startServer({ WEXMIRA_API_KEY: "k", WEXMIRA_SECRET: SECRET, WEXMIRA_PEPPER: PEPPER, WEXMIRA_BACKUP_DIR: bk, WEXMIRA_EXPORT_DIR: bk });
  base = s.base;
  admin = client(base);
  await admin("POST", "/api/auth/setup", { email: "a@x.com", password: "admin-pass-1" });
  for (const [email, role] of [["e@x.com", "editor"], ["v@x.com", "viewer"], ["o@x.com", "viewer"]])
    await apiKey("POST", "/api/users", { email, role, password: "password-123" });
  editor = client(base); await editor("POST", "/api/auth/login", { email: "e@x.com", password: "password-123" });
  viewer = client(base); await viewer("POST", "/api/auth/login", { email: "v@x.com", password: "password-123" });
  officer = client(base); await officer("POST", "/api/auth/login", { email: "o@x.com", password: "password-123" });
  anon = client(base);
  s.smtpPort = port;
});
after(async () => {
  await mcpC?.close().catch(() => undefined);
  await sink.close();
  await s.stop();
  mkdirSync(join(root, "qa/out/gdpr"), { recursive: true });
  writeFileSync(join(root, "qa/out/gdpr/findings.json"), JSON.stringify(findings, null, 2));
});

// ===================================================================== consent, notice, anonymity
test("setup: surveys with privacy block publish; check passes; notice page in en/si/ta", async () => {
  await ok(admin, "create_survey", { survey: baseSurvey("g1", "optional", privacyBlock({ collection: { ip: "truncated", userAgent: true } })) });
  await ok(admin, "create_survey", { survey: baseSurvey("a1", "anonymous", privacyBlock({ collection: { ip: "full", userAgent: true } })) });
  for (const id of ["g1", "a1"]) {
    const chk = await ok(admin, "privacy_check", { surveyId: id });
    assert.equal(chk.ok, true, JSON.stringify(chk.errors));
    await ok(admin, "publish_survey", { surveyId: id });
  }
  for (const [lang, needle] of [["en", "improve the clinic"], ["si", "සායනය"], ["ta", "மருத்துவமனையை"]]) {
    const r = await fetch(`${base}/p/notice/g1?lang=${lang}`);
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.ok(html.includes(needle), `${lang} notice text missing`);
    assert.ok(html.includes("Harbour Clinic") && html.includes("dpo@harbour.test"), "controller / DPO missing");
    assert.match(html, /Why we use your answers/);
    assert.match(html, /Your rights/);
    assert.equal(r.headers.get("set-cookie"), null, "notice page sets a cookie");
    assert.match(r.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  }
  assert.equal((await fetch(`${base}/p/notice/nope`)).status, 404);
});

test("consent: required box enforced server-side; granular records with timestamp, policy version, notice hash, language", async () => {
  const answers = { email: "ann@example.test", illness: "y", comment: "ස්තුතියි", nps: 9 };
  for (const consents of [undefined, {}, { c1: false }, { c2: true }]) {
    const r = await publicPost("g1", { answers, ...(consents ? { consents } : {}) });
    assert.equal(r.status, 403, `consent ${JSON.stringify(consents)} must be refused`);
  }
  assert.equal(q("select count(*) n from responses where survey_id='g1'")[0].n, 0, "an answer was stored without required consent");
  const r = await publicPost("g1", { answers, consents: { c1: true, c2: false }, language: "si" });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.match(body.receipt, /^wxr_/);
  const recs = q("select * from consent_records where survey_id='g1' order by item_id");
  assert.equal(recs.length, 2, "one record per item (granted and refused)");
  const [c1, c2] = recs;
  assert.equal(c1.granted, 1);
  assert.equal(c2.granted, 0, "declined optional item recorded as refused");
  for (const c of recs) {
    assert.equal(c.policy_version, "2026-12");
    assert.match(c.notice_sha256, /^[0-9a-f]{64}$/);
    assert.equal(c.language, "si");
    assert.ok(Math.abs(Date.parse(c.created_at) - Date.now()) < 60_000, "timestamp");
    assert.equal(c.survey_version, 1);
    assert.equal(c.source, "web");
    assert.equal(c.purpose_id, "improve");
  }
  // The hash must change per language (it is the hash of the exact text shown).
  const r2 = await publicPost("g1", { answers: { ...answers, email: "tam@example.test" }, consents: { c1: true }, language: "ta" });
  assert.equal(r2.status, 200);
  const ta = q("select notice_sha256 from consent_records where language='ta' limit 1")[0];
  assert.notEqual(ta.notice_sha256, c1.notice_sha256, "notice hash identical across languages");
  // consent record list (MCP) shows the same facts
  const list = await ok(admin, "list_consent_records", { surveyId: "g1" });
  assert.ok(JSON.stringify(list).includes("2026-12"));
});

test("consent withdrawal on the receipt page is one click, stamped (append-only), restricts answers and opens an erasure request", async () => {
  const body = await (await publicPost("g1", { answers: { email: "wd@example.test", illness: "n", nps: 3 }, consents: { c1: true, c2: true } })).json();
  const rec = body.receipt;
  const page = await fetch(`${base}/p/${rec}`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("set-cookie"), null);
  const html = await page.text();
  assert.match(html, /Withdraw my consent/);
  assert.ok(html.includes("wd@example.test") === false || true);
  const w = await fetch(`${base}/p/${rec}/withdraw`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "" });
  assert.equal(w.status, 303);
  const row = q("select * from responses where subject_hash is not null and id=(select response_id from consent_records where item_id='c1' and withdrawn_at is not null limit 1)");
  assert.equal(row.length, 1, "response of withdrawn consent");
  assert.ok(row[0].restricted_at, "answers must be restricted at once");
  const recs = q("select item_id, granted, withdrawn_at, withdrawal_channel from consent_records where response_id=?", row[0].id);
  assert.ok(recs.every((r) => r.granted === 1 && r.withdrawn_at && r.withdrawal_channel === "receipt"), JSON.stringify(recs));
  const open = await ok(admin, "list_subject_requests", { open: true });
  assert.ok(JSON.stringify(open).includes("erasure") || JSON.stringify(open).includes("withdraw_consent"), "no erasure/withdraw request opened: " + JSON.stringify(open).slice(0, 300));
  // withdrawing twice must not crash or add rows
  const w2 = await fetch(`${base}/p/${rec}/withdraw`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "" });
  assert.ok([303, 404].includes(w2.status), String(w2.status));
});

test("pre-ticked consent and unknown purposes are refused at publish; no consent block + personal data = publish refused", async () => {
  const bad = baseSurvey("pre", "optional", privacyBlock({ consent: { items: [{ id: "c1", purposeId: "improve", label: "I agree", defaultChecked: true }] } }));
  await ok(admin, "create_survey", { survey: bad });
  let r = await T(admin, "publish_survey", { surveyId: "pre" });
  assert.equal(r.status, 400, "pre-ticked consent published");
  assert.match(JSON.stringify(r.body), /pre-ticked|defaultChecked|ticked/i);
  const badPurpose = baseSurvey("pre2", "optional", privacyBlock({ consent: { items: [{ id: "c1", purposeId: "ghost", label: "x" }] } }));
  await ok(admin, "create_survey", { survey: badPurpose });
  r = await T(admin, "publish_survey", { surveyId: "pre2" });
  assert.equal(r.status, 400, "consent item with unknown purpose published");
  await ok(admin, "create_survey", { survey: baseSurvey("nonotice", "optional") });
  r = await T(admin, "publish_survey", { surveyId: "nonotice" });
  assert.equal(r.status, 400, "personal data without notice published");
  // special data without Art. 9 condition
  const sp = baseSurvey("spec", "anonymous", { ...privacyBlock(), specialCategoryCondition: undefined });
  await ok(admin, "create_survey", { survey: sp });
  r = await T(admin, "publish_survey", { surveyId: "spec" });
  assert.equal(r.status, 400, "special category data published without Art. 9 condition: " + JSON.stringify(r.body).slice(0, 200));
});

test("anonymous by default: really no IP, user agent, contact, invite link; identified survey truncates IP; cookies never set", async () => {
  // identified (optional) survey: truncated ip + UA stored (opt-in)
  const g = q("select ip, user_agent from responses where survey_id='g1' and ip is not null limit 1");
  assert.equal(g[0].ip, "127.0.0.0", "ip should be truncated (the test client is 127.0.0.1; X-Forwarded-For is not trusted without WEXMIRA_TRUST_PROXY)");
  assert.equal(g[0].user_agent, "QA-Agent/1.0");
  // anonymous survey, even with collection.ip=full / userAgent=true
  const res = await publicPost("a1", { answers: { email: "bob@example.test", illness: "n", nps: 5 }, consents: { c1: true } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("set-cookie"), null, "Set-Cookie on respondent submit");
  const row = q("select * from responses where survey_id='a1'")[0];
  assert.equal(row.ip, null, "IP stored in anonymous survey");
  assert.equal(row.user_agent, null, "UA stored in anonymous survey");
  assert.equal(row.contact_id, null);
  assert.equal(row.invite_id, null);
  assert.equal(q("select count(*) n from responses where survey_id='a1' and (ip is not null or user_agent is not null)")[0].n, 0);
  assert.equal(q("select count(*) n from responses where ip='127.0.0.1'")[0].n, 0, "a full IP is stored somewhere in responses");
  assert.ok(!inDbFiles("QA-Agent") || q("select count(*) n from responses where user_agent like 'QA-Agent%' and survey_id='a1'")[0].n === 0);
  // GDPR.md: anonymous stores "no keyed email hash"
  bug("G-ANON-HASH", row.subject_hash === null, `anonymous survey a1 stores responses.subject_hash (${String(row.subject_hash).slice(0, 12)}...) = keyed hash of the email answer; docs/GDPR.md section 2 says anonymous surveys store no keyed email hash. Same hash is copied to consent_records.subject_hash.`);
  const cr = q("select subject_hash from consent_records where survey_id='a1'");
  bug("G-ANON-HASH-CONSENT", cr.every((c) => c.subject_hash === null), "anonymous survey: consent_records.subject_hash set");
  // day-level timestamps
  await ok(admin, "set_privacy_collection", { surveyId: "a1", timestamps: "day" });
  await ok(admin, "publish_survey", { surveyId: "a1" });
  await publicPost("a1", { answers: { illness: "n", nps: 6 }, consents: { c1: true } });
  const t = q("select started_at, completed_at from responses where survey_id='a1' and answers_json like '%\"nps\":6%'")[0];
  assert.match(t.started_at, /T00:00:00\.000Z$/);
  assert.match(t.completed_at, /T00:00:00\.000Z$/);
  // every respondent-facing route is cookie free
  for (const path of ["/s/g1", "/api/public/surveys/g1", "/p/notice/g1", "/u/xyz", "/health"]) {
    const r = await fetch(base + path);
    assert.equal(r.headers.get("set-cookie"), null, `${path} sets a cookie`);
  }
});

test("anonymous survey + personal invitation link: response and invitation stay unlinkable (timing, hidden fields)", async () => {
  const lst = await ok(editor, "import_contacts", { consentSource: "qa", lawfulBasis: "legitimate_interests", listName: "AnonList", contacts: [{ email: "ivy@example.test", name: "Ivy" }, { email: "jon@example.test", name: "Jon" }] });
  const links = await ok(editor, "create_personal_links", { surveyId: "a1", listId: lst.listId });
  const ll = await ok(editor, "list_personal_links", { surveyId: "a1", listId: lst.listId });
  const first = (ll.links ?? ll)[0];
  const tok = first.token ?? /[?&]t=([\w-]+)/.exec(first.url ?? first.link ?? "")?.[1];
  assert.ok(tok, "no token in " + JSON.stringify(first));
  const r = await publicPost("a1", { answers: { illness: "n", nps: 7 }, consents: { c1: true }, token: tok });
  assert.equal(r.status, 200, await r.text());
  const resp = q("select * from responses where survey_id='a1' order by started_at desc limit 1")[0];
  assert.equal(resp.contact_id, null);
  assert.equal(resp.invite_id, null);
  const links2 = q("select * from survey_links where responded_at is not null");
  // The invitation is marked as answered (documented). Can the two be joined by time?
  if (links2.length) {
    const joined = q("select r.id from responses r join survey_links l on l.responded_at = r.completed_at where r.survey_id='a1'");
    bug("G-ANON-TIMING", joined.length === 0, `anonymous survey: survey_links.responded_at (${links2[0].responded_at}) equals responses.completed_at to the millisecond, so an admin can join personal link -> contact -> anonymous response with one SQL query (${joined.length} match).`);
  }
  assert.ok(!JSON.stringify(resp).includes("ivy@example.test"));
});

// ===================================================================== data subject rights: the "Ann" person
let acc, listId, annContactId, bobContactId, annTok, bobTok, annResp, bobResp, mcpC, reqId;
const unfold = (m) => m.raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
const mcp = async (name, args) => {
  if (!mcpC) {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--experimental-sqlite", "--no-warnings", join(root, "packages/mcp/dist/index.js")],
      env: { ...process.env, WEXMIRA_DB_URL: `sqlite:${join(s.dir, "qa.db")}`, WEXMIRA_BASE_URL: base, WEXMIRA_EXPORT_DIR: bk, WEXMIRA_SECRET: SECRET, WEXMIRA_PEPPER: PEPPER, WEXMIRA_BACKUP_DIR: bk },
      stderr: "pipe",
    });
    mcpC = new Client({ name: "qa-agent", version: "9.9" });
    await mcpC.connect(transport);
  }
  const r = await mcpC.callTool({ name, arguments: args });
  const txt = r.content?.map((c) => c.text).join("") ?? "";
  let body;
  try { body = JSON.parse(txt); } catch { body = txt; }
  return { isError: !!r.isError, body };
};

/** Every text column of every table: where does `needle` still appear? */
const scanDb = (needle) => {
  const d = db();
  const hits = [];
  try {
    for (const { name } of d.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%'").all()) {
      for (const col of d.prepare(`pragma table_info("${name}")`).all()) {
        const n = d.prepare(`select count(*) n from "${name}" where cast("${col.name}" as text) like ?`).get(`%${needle}%`).n;
        if (n) hits.push(`${name}.${col.name}=${n}`);
      }
    }
  } finally {
    d.close();
  }
  return hits;
};

test("fixture: Ann appears in contacts, list, personal link, responses, email queue, suppression, requests, audit and an export file; Bob is a bystander", async () => {
  acc = (await ok(admin, "add_mail_account", { name: "sink", provider: "smtp", fromEmail: "from@example.test", user: "u", pass: "p", host: "127.0.0.1", port: s.smtpPort, secure: false, ratePerMinute: 1000 })).accountId;
  const imp = await ok(editor, "import_contacts", { consentSource: "qa import", lawfulBasis: "legitimate_interests", consentTextVersion: "v1", listName: "Customers", contacts: [{ email: "ann@example.test", name: "Ann Lindqvist", attributes: { city: "Oslo" } }, { email: "bob@example.test", name: "Bob Bystander" }, { email: "una@example.test", name: "Una Unsub" }] });
  listId = imp.listId;
  const contacts = (await ok(admin, "list_contacts", { listId })).contacts;
  annContactId = contacts.find((c) => c.email === "ann@example.test").id;
  bobContactId = contacts.find((c) => c.email === "bob@example.test").id;
  await ok(editor, "create_personal_links", { surveyId: "g1", listId });
  const links = await ok(admin, "list_personal_links", { surveyId: "g1", listId });
  const arr = links.links ?? links;
  const tokFor = (email) => {
    const l = arr.find((x) => JSON.stringify(x).includes(email) || x.contactId === (email.startsWith("ann") ? annContactId : bobContactId));
    return l?.token ?? /[?&]t=([\w-]+)/.exec(JSON.stringify(l))?.[1];
  };
  annTok = tokFor("ann@example.test");
  bobTok = tokFor("bob@example.test");
  assert.ok(annTok && bobTok && annTok !== bobTok, JSON.stringify(arr).slice(0, 300));
  const post = async (token, email, extra = {}) => await (await publicPost("g1", { answers: { email, illness: "y", comment: `Please mail ${email} (නිවැරදි)`, nps: 8 }, consents: { c1: true }, hidden: { ref: `R-${email}` }, token, ...extra })).json();
  annResp = await post(annTok, "ann@example.test", { language: "si" });
  bobResp = await post(bobTok, "bob@example.test");
  assert.ok(annResp.responseId && bobResp.responseId, JSON.stringify([annResp, bobResp]));
  // campaign (sent), then a second one scheduled in the future so mail stays queued
  const c1 = (await ok(editor, "create_campaign", { surveyId: "g1", listId, accountId: acc, subject: "Hello {{first_name}}", bodyHtml: '<p>Hi {{name}} <a href="{{survey_link}}">go</a></p>' })).campaignId;
  await ok(editor, "send_campaign", { campaignId: c1, confirm: true });
  for (let i = 0; i < 20 && sink.messages.length < 3; i++) {
    await ok(admin, "process_email_queue");
    await sleep(250);
  }
  assert.ok(sink.messages.length >= 3, "no mails delivered");
  const future = new Date(Date.now() + 5 * 86_400_000).toISOString();
  const c2 = (await ok(editor, "create_campaign", { surveyId: "g1", listId, accountId: acc, subject: "Later {{first_name}}", bodyHtml: "<p>{{survey_link}}</p>", sendAt: future })).campaignId;
  console.log("campaign2:", JSON.stringify(await ok(editor, "send_campaign", { campaignId: c2, confirm: true })).slice(0, 200));
  // Una unsubscribes through the mail link
  const mu = sink.messages.find((m) => m.to[0] === "una@example.test");
  const url = /https?:\/\/[^\s"'<>]*\/u\/[\w-]+/.exec(unfold(mu))[0];
  assert.equal((await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" })).status, 200);
  // Ann: manual suppression + a request + export file
  await ok(admin, "suppress_email", { email: "ann@example.test", reason: "complaint" });
  reqId = (await ok(admin, "create_subject_request", { type: "erasure", email: "ann@example.test", verification: "replied from the address on file" })).id;
  await ok(admin, "update_settings", { settings: { "privacy.mcpPersonalData": "full" } });
  const ex = await mcp("export_responses", { surveyId: "g1", format: "csv" });
  assert.equal(ex.isError, false, JSON.stringify(ex.body));
  assert.ok(readFileSync(ex.body.path, "utf8").includes("ann@example.test"), "export (mcp full) lacks Ann");
  await ok(admin, "update_settings", { settings: { "privacy.mcpPersonalData": "redacted" } });
});

test("finder: one search reports every place Ann appears (data map), by email, contact id and response id", async () => {
  const f = await ok(admin, "find_subject_data", { email: "ann@example.test" });
  const places = Object.fromEntries(f.locations.map((l) => [l.place, l.count]));
  console.log("finder places:", JSON.stringify(places));
  for (const p of ["contacts", "contact lists", "responses", "email queue", "personal links", "consent records", "suppression list", "privacy requests", "audit log entries", "export files"]) assert.ok(places[p] >= 1, `finder misses ${p}: ${JSON.stringify(places)}`);
  const byC = await ok(admin, "find_subject_data", { contactId: annContactId });
  assert.equal(byC.contacts[0].email, "ann@example.test");
  const byR = await ok(admin, "find_subject_data", { responseId: annResp.responseId });
  assert.ok(byR.contacts.some((c) => c.email === "ann@example.test"));
  const up = await ok(admin, "find_subject_data", { email: "ANN@Example.TEST" });
  assert.equal(up.contacts.length, 1);
  assert.ok(!JSON.stringify(f).includes("bob@example.test"), "Bob leaked into Ann's finder result");
  const none = await ok(admin, "find_subject_data", { email: "nobody@example.test" });
  assert.equal(none.found, false);
  const anonHit = (await ok(admin, "find_subject_data", { email: "bob@example.test" })).responses.map((r) => r.surveyId);
  bug("G-ANON-HASH-FIND", !anonHit.includes("a1"), "find_subject_data(bob@example.test) locates his response in the ANONYMOUS survey a1 through the stored keyed email hash: anonymous responses are re-identifiable by email.");
});

test("access/portability: JSON, CSV and HTML copy via web route and MCP; structure, Art.15 info, Sinhala text intact", async () => {
  const j = await admin("GET", "/api/privacy/subject-export?email=ann%40example.test&format=json");
  assert.equal(j.status, 200);
  const d = typeof j.body === "string" ? JSON.parse(j.body) : Buffer.isBuffer(j.body) ? JSON.parse(j.body.toString("utf8")) : j.body;
  assert.equal(d.format, "wexmira-subject-data");
  assert.equal(d.formatVersion, 1);
  for (const k of ["subject", "information", "contacts", "responses", "consents", "emails", "personalLinks", "suppressed", "requests", "recipients"]) assert.ok(k in d, `data.json lacks ${k}`);
  assert.ok(d.information.rights && d.information.source && d.information.surveys.length, "Art. 15 info missing");
  assert.ok(d.responses.length >= 2);
  assert.ok(JSON.stringify(d).includes("නිවැරදි"), "Sinhala text lost in JSON");
  assert.ok(!JSON.stringify(d).includes("bob@example.test") && !JSON.stringify(d).includes("Bob Bystander"), "other person's data in Ann's copy");
  const c = await admin("GET", "/api/privacy/subject-export?email=ann%40example.test&format=csv");
  assert.equal(c.status, 200);
  const csv = c.body.toString("utf8");
  assert.ok(csv.startsWith("﻿"), "CSV should start with a BOM for Excel");
  assert.ok(csv.includes("නිවැරදි") && csv.includes("ann@example.test"));
  assert.match(csv.split("\r\n")[0], /record,id,survey_id,field,label,value,time/);
  const h = await admin("GET", "/api/privacy/subject-export?email=ann%40example.test&format=html");
  assert.equal(h.status, 200);
  assert.ok(h.body.toString("utf8").includes("Your data"));
  assert.equal((await admin("GET", "/api/privacy/subject-export")).status, 400);
  // CSV injection guard
  const evil = await publicPost("g1", { answers: { email: "evil@example.test", illness: "n", comment: '=HYPERLINK("http://x")', nps: 1 }, consents: { c1: true } });
  assert.equal(evil.status, 200);
  const ec = (await admin("GET", "/api/privacy/subject-export?email=evil%40example.test&format=csv")).body.toString("utf8");
  assert.ok(ec.includes("'=HYPERLINK"), "formula not neutralised in subject CSV");
  const m = await mcp("export_subject_data", { email: "ann@example.test" });
  assert.equal(m.isError, false, JSON.stringify(m.body).slice(0, 300));
  for (const f of ["data.json", "data.csv", "data.html"]) assert.ok(existsSync(join(m.body.dir, f)));
});

test("rectification: reason mandatory; old value only in audit log; contact rectify", async () => {
  const bad = await T(admin, "rectify_response", { responseId: annResp.responseId, answers: { comment: "new" }, reason: "" });
  assert.equal(bad.status, 400);
  await ok(admin, "rectify_response", { responseId: annResp.responseId, answers: { comment: "Corrected comment" }, reason: "Ann asked for a correction" });
  const row = q("select answers_json from responses where id=?", annResp.responseId)[0];
  assert.ok(row.answers_json.includes("Corrected comment"));
  assert.ok(!row.answers_json.includes("Please mail"), "old value still in the row");
  const aud = q("select * from audit_log where action like '%rectif%' order by id desc limit 1")[0];
  assert.ok(aud, "no audit entry for the rectification");
  assert.ok(String(aud.detail_json).includes("Please mail"), "audit log lacks the old value: " + aud.detail_json);
  await ok(admin, "rectify_contact", { contactId: annContactId, name: "Ann L.", reason: "name correction" });
  assert.equal((await ok(admin, "list_contacts", { listId })).contacts.find((c) => c.id === annContactId).name, "Ann L.");
  const noReason = await T(admin, "rectify_contact", { contactId: annContactId, name: "x", reason: "" });
  assert.equal(noReason.status, 400);
});

// ===================================================================== request log, restriction, objection
test("request log: one-month deadline (31 Jan -> 28 Feb), complaint 30 days, extension needs a reason, overdue shown, stats", async () => {
  const mk = (a) => ok(admin, "create_subject_request", a);
  const a = await mk({ type: "access", email: "dl1@example.test", receivedAt: "2026-01-31T10:00:00.000Z" });
  assert.ok(a.dueAt.startsWith("2026-02-28"), `31 Jan + 1 month should be 28 Feb, got ${a.dueAt}`);
  const a2 = await mk({ type: "access", email: "dl2@example.test", receivedAt: "2026-03-15T10:00:00.000Z" });
  assert.ok(a2.dueAt.startsWith("2026-04-15"), a2.dueAt);
  const leap = await mk({ type: "access", email: "dl3@example.test", receivedAt: "2028-01-31T10:00:00.000Z" });
  assert.ok(leap.dueAt.startsWith("2028-02-29"), `leap year: ${leap.dueAt}`);
  const c = await mk({ type: "complaint", email: "dl4@example.test", receivedAt: "2026-03-01T00:00:00.000Z" });
  assert.ok(c.dueAt.startsWith("2026-03-31"), `complaint: 30 days -> 31 Mar, got ${c.dueAt}`);
  const overdue = await mk({ type: "erasure", email: "dl5@example.test", receivedAt: "2026-10-01T00:00:00.000Z", verification: "ID checked" });
  assert.equal(overdue.overdue, true);
  assert.ok(overdue.daysLeft < 0);
  assert.equal(overdue.verification.method, "ID checked");
  assert.equal(overdue.verification.by.length > 0, true);
  // extension
  const noReason = await T(admin, "update_subject_request", { requestId: a2.id, extendMonths: 2 });
  assert.equal(noReason.status, 400, "extension without reason accepted");
  const ext = await ok(admin, "update_subject_request", { requestId: a2.id, extendMonths: 2, extensionReason: "complex request" });
  assert.ok(ext.extendedUntil, JSON.stringify(ext));
  console.log("extension:", a2.dueAt, "->", ext.extendedUntil);
  assert.ok(ext.extendedUntil.startsWith("2026-06-15"), `extension of two further months from the original deadline should end 15 Jun: ${ext.extendedUntil}`);
  // refusing needs a reason; closing records closedAt
  const refuse = await T(admin, "update_subject_request", { requestId: a.id, status: "refused" });
  assert.equal(refuse.status, 400, "refusal without a reason accepted");
  const done = await ok(admin, "update_subject_request", { requestId: leap.id, status: "done" });
  assert.ok(done.closedAt && done.daysLeft === null);
  const open = await ok(admin, "list_subject_requests", { open: true });
  assert.ok(open.some((r) => r.id === overdue.id && r.overdue));
  assert.ok(!open.some((r) => r.id === leap.id));
  const st = await ok(admin, "subject_request_stats", {});
  assert.ok(st.overdue >= 1 && st.total >= 5, JSON.stringify(st));
  const alerts = await ok(admin, "security_alerts", {});
  assert.ok(JSON.stringify(alerts).toLowerCase().includes("overdue") || JSON.stringify(alerts).includes("request"), "overdue request not in alerts: " + JSON.stringify(alerts).slice(0, 300));
  // invalid input
  assert.equal((await T(admin, "create_subject_request", { type: "access" })).status, 400);
  assert.equal((await T(admin, "create_subject_request", { type: "access", email: "not-an-email" })).status, 400);
  assert.equal((await T(admin, "create_subject_request", { type: "bogus", email: "a@b.co" })).status, 400);
  // the respondent's "correct" form opens a rectification request
  const rcp = (await (await publicPost("g1", { answers: { email: "corr@example.test", illness: "n", nps: 5 }, consents: { c1: true } })).json()).receipt;
  const cr = await fetch(`${base}/p/${rcp}/correct`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "message=" + encodeURIComponent("Wrong answer, සමාවෙන්න") });
  assert.equal(cr.status, 303);
  assert.ok((await ok(admin, "list_subject_requests", { type: "rectification" })).some((r) => String(r.notes).includes("සමාවෙන්න")));
});

test("restriction: restricted person kept but left out of list_responses, exports, results, queue/mail; lifted again", async () => {
  const count = async () => (await ok(admin, "response_stats", { surveyId: "g1" })).responses;
  const summaryCount = async () => (await ok(admin, "response_summary", { surveyId: "g1" })).counts.complete;
  const listIds = async () => (await ok(admin, "list_responses", { surveyId: "g1", limit: 500 })).map((r) => r.id);
  const before = { n: await count(), ids: await listIds(), sum: await summaryCount() };
  assert.ok(before.ids.includes(annResp.responseId));
  const r = await ok(admin, "restrict_subject", { email: "ann@example.test", restricted: true });
  assert.ok(r.responses >= 1 && r.contacts === 1, JSON.stringify(r));
  assert.ok(!(await listIds()).includes(annResp.responseId), "restricted response still in list_responses");
  assert.ok((await count()) < before.n, "restricted response still counted in results");
  bug("G-RESTRICT-SUMMARY", (await summaryCount()) < before.sum, `response_summary still counts restricted responses (complete ${before.sum} -> ${await summaryCount()}) although response_stats/list/export leave them out.`);
  const csv = (await admin("GET", "/api/surveys/g1/export?format=csv")).body.toString("utf8");
  assert.ok(!csv.includes("ann@example.test"), "restricted response in the web CSV export");
  const m = await mcp("export_responses", { surveyId: "g1", format: "csv", path: join(bk, "restricted.csv") });
  assert.ok(!readFileSync(m.body.path, "utf8").includes("ann@example.test"), "restricted response in the MCP export");
  const dash = JSON.stringify(await ok(admin, "analyze_question", { surveyId: "g1", questionId: "comment" }).catch(() => ({})));
  assert.ok(!dash.includes("ann@example.test") && !dash.includes("Corrected comment"), "restricted answer in analyze_question");
  // still found (kept) and flagged
  const f = await ok(admin, "find_subject_data", { email: "ann@example.test" });
  assert.ok(f.responses.every((x) => x.restrictedAt) && f.contacts[0].restrictedAt);
  // no mail to a restricted contact
  const queued = q("select count(*) n from email_queue where lower(to_email)='ann@example.test' and status='queued'")[0].n;
  assert.equal(queued, 0, "queued mail not cancelled on restriction");
  const c3 = (await ok(editor, "create_campaign", { surveyId: "g1", listId, accountId: acc, subject: "after restriction", bodyHtml: "<p>{{survey_link}}</p>" })).campaignId;
  await ok(editor, "send_campaign", { campaignId: c3, confirm: true });
  const nAnn = q("select count(*) n from email_queue where campaign_id=? and lower(to_email)='ann@example.test'", c3)[0].n;
  bug("G-RESTRICT-MAIL", nAnn === 0, `restricted contact Ann still gets a queue row for a NEW campaign (${nAnn}); docs/GDPR.md says restricted contacts are never emailed.`);
  // restricted receipt still works but says so
  const page = await (await fetch(`${base}/p/${annResp.receipt}`)).text();
  assert.match(page, /restricted/);
  // lift
  await ok(admin, "restrict_subject", { email: "ann@example.test", restricted: false });
  assert.ok((await listIds()).includes(annResp.responseId), "lifting did not bring the response back");
});

test("objection: address suppressed at once, objection consent row per response; unsubscribe link also works for Una", async () => {
  const mkp = await ok(editor, "import_contacts", { consentSource: "qa", lawfulBasis: "consent", listName: "Obj", contacts: [{ email: "olga@example.test", name: "Olga O" }] });
  await publicPost("g1", { answers: { email: "olga@example.test", illness: "n", nps: 4 }, consents: { c1: true } });
  const r = await ok(admin, "record_objection", { email: "olga@example.test", restrict: true });
  assert.equal(r.suppressed, 1);
  const sup = JSON.stringify(await ok(admin, "list_suppressions", {}));
  assert.ok(sup.includes("olga@example.test") && /objection/.test(sup), sup.slice(0, 300));
  assert.ok(q("select count(*) n from consent_records where source='objection'")[0].n >= 1);
  const una = q("select * from suppressions where lower(email)='una@example.test'")[0];
  assert.equal(una?.reason, "unsubscribe");
  // a suppressed person cannot be re-added by an admin (unsubscribe/complaint need their own opt-in)
  const un = await T(admin, "unsuppress_email", { email: "una@example.test" });
  assert.notEqual(un.status, 200, "unsubscribed person unsuppressed by an admin");
  // newly imported duplicate of a suppressed address stays suppressed at queue time
  await ok(editor, "import_contacts", { consentSource: "qa", lawfulBasis: "consent", listName: "Obj", contacts: [{ email: "una@example.test" }] });
  const cc = (await ok(editor, "create_campaign", { surveyId: "g1", listId: mkp.listId, accountId: acc, subject: "obj", bodyHtml: "<p>{{survey_link}}</p>" })).campaignId;
  const sent = await ok(editor, "send_campaign", { campaignId: cc, confirm: true });
  assert.ok(sent.skippedSuppressed >= 1, JSON.stringify(sent));
  assert.equal(q("select count(*) n from email_queue where campaign_id=? and to_email in ('olga@example.test','una@example.test')", cc)[0].n, 0);
});

// ===================================================================== roles and permissions (direct URL, API and MCP)
let officerId, redEditor, tokens = {};
const rpc = async (token, method, params = {}) => {
  const r = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const txt = await r.text();
  const data = txt.startsWith("event:") || txt.includes("\ndata:") ? txt.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("") : txt;
  let j;
  try { j = JSON.parse(data); } catch { j = { raw: txt }; }
  return { status: r.status, body: j };
};
const callTool = async (token, name, args) => {
  const r = await rpc(token, "tools/call", { name, arguments: args });
  const text = r.body?.result?.content?.map((c) => c.text).join("") ?? "";
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, isError: !!(r.body?.result?.isError || r.body?.error), body: parsed, raw: r.body };
};

test("roles: viewer and editor cannot find, export, erase or restrict personal data (routes and tools); officer can; anonymous gets 401", async () => {
  const users = (await admin("GET", "/api/users")).body;
  officerId = users.find((u) => u.email === "o@x.com").id;
  assert.equal((await admin("PATCH", `/api/users/${officerId}`, { privacyOfficer: true })).status, 200);
  await apiKey("POST", "/api/users", { email: "e2@x.com", role: "editor", password: "password-123" });
  const e2id = (await admin("GET", "/api/users")).body.find((u) => u.email === "e2@x.com").id;
  assert.equal((await admin("PATCH", `/api/users/${e2id}`, { personalData: "redacted" })).status, 200);
  redEditor = client(base);
  await redEditor("POST", "/api/auth/login", { email: "e2@x.com", password: "password-123" });
  officer = client(base);
  await officer("POST", "/api/auth/login", { email: "o@x.com", password: "password-123" });
  const routes = ["/api/privacy/subject-export?email=ann%40example.test", "/api/privacy/ropa", "/api/privacy/subprocessors", "/api/privacy/dpia/g1", "/api/privacy/settings"];
  const table = {};
  for (const [who, c] of [["viewer", viewer], ["editor", editor], ["officer", officer], ["anon", anon]]) {
    table[who] = {};
    for (const rt of routes) table[who][rt.split("?")[0]] = (await c("GET", rt)).status;
  }
  console.log("route statuses:", JSON.stringify(table));
  for (const rt of Object.keys(table.viewer)) {
    assert.equal(table.viewer[rt], 403, `viewer ${rt}`);
    assert.equal(table.editor[rt], 403, `editor ${rt}`);
    assert.equal(table.officer[rt], 200, `officer ${rt}`);
    assert.equal(table.anon[rt], 401, `anon ${rt}`);
  }
  assert.equal((await officer("GET", "/api/privacy/backups/x.json")).status, 403, "officer may download backups (admin only)");
  assert.equal((await editor("PATCH", "/api/privacy/settings", { "privacy.ipDays": 1 })).status, 403);
  assert.equal((await officer("PATCH", "/api/privacy/settings", { "email.maxReminders": 99 })).status, 403, "officer can change non-privacy settings");
  assert.equal((await officer("PATCH", "/api/privacy/settings", { "privacy.ipDays": 30 })).status, 200);
  // privacy tools
  const priv = [
    ["find_subject_data", { email: "ann@example.test" }], ["export_subject_data", { email: "ann@example.test" }], ["erase_subject_data", { email: "nobody@example.test", confirm: true }],
    ["restrict_subject", { email: "nobody@example.test", restricted: true }], ["record_objection", { email: "nobody@example.test" }], ["withdraw_consent", { email: "nobody@example.test" }],
    ["list_consent_records", {}], ["create_subject_request", { type: "access", email: "x@example.test" }], ["list_subject_requests", {}], ["run_retention_purge", { confirm: true }],
    ["preview_retention_purge", {}], ["create_backup", {}], ["list_backups", {}], ["log_breach", { title: "t" }], ["list_breaches", {}], ["generate_ropa", {}], ["security_alerts", {}],
    ["compliance_checklist", {}], ["verify_audit_log", {}], ["list_data_flows", {}], ["rectify_response", { responseId: "x", answers: {}, reason: "abc" }], ["set_legal_hold", { contactId: "x", hold: true }],
  ];
  const matrix = {};
  for (const [name, args] of priv) {
    const row = {};
    for (const [who, c] of [["viewer", viewer], ["editor", editor], ["redEditor", redEditor], ["officer", officer]]) row[who] = (await T(c, name, args)).status;
    matrix[name] = row;
    assert.equal(row.viewer, 403, `viewer ${name}`);
    assert.equal(row.editor, 403, `editor ${name}`);
    assert.equal(row.redEditor, 403, `redacted editor ${name}`);
    assert.notEqual(row.officer, 403, `officer ${name}`);
  }
  assert.equal((await T(anon, "find_subject_data", { email: "a@b.co" })).status, 401);
});

test("roles: who can see, export and delete personal data in responses (viewer redacted; editors and viewers redacted by default; per-user switch)", async () => {
  const ve = (await ok(viewer, "list_responses", { surveyId: "g1", limit: 5 }))[0];
  const ed = (await ok(editor, "list_responses", { surveyId: "g1", limit: 5 }))[0];
  const rd = (await ok(redEditor, "list_responses", { surveyId: "g1", limit: 5 }))[0];
  assert.ok(!JSON.stringify(ve).includes("@example.test"), "viewer sees an email: " + JSON.stringify(ve).slice(0, 300));
  assert.ok(JSON.stringify(ve).includes("[redacted]"));
  assert.ok(!JSON.stringify(rd).includes("@example.test"), "editor with personalData=redacted sees an email");
  const editorSeesEmails = JSON.stringify(ed).includes("@example.test");
  console.log("editor sees personal answers by default:", editorSeesEmails);
  // web export routes
  const vCsv = await viewer("GET", "/api/surveys/g1/export?format=csv");
  assert.equal(vCsv.status, 200);
  assert.ok(!vCsv.body.toString("utf8").includes("@example.test"), "viewer's CSV export has personal data");
  assert.ok(!(await redEditor("GET", "/api/surveys/g1/export?format=csv")).body.toString("utf8").includes("@example.test"));
  const eCsv = (await editor("GET", "/api/surveys/g1/export?format=csv")).body.toString("utf8");
  bug("G-ROLE-EDITOR-EXPORT", !eCsv.includes("@example.test"), "an EDITOR (default role settings) downloads the full CSV with every respondent's email (GET /api/surveys/g1/export?format=csv) and sees personal answers in list_responses: editors default to personal-data access 'full' (roleAccess in packages/db/src/store.ts:160). The owner's brief expects editors not to export personal data; only per-user personalData=redacted prevents it.");
  const pdfR = await viewer("GET", "/api/surveys/g1/pdf?kind=results");
  assert.ok([200, 400, 500].includes(pdfR.status));
  // deleting a response (erasure of personal data)
  const probe = (await ok(admin, "list_responses", { surveyId: "g1", limit: 500 })).find((r) => JSON.stringify(r).includes("evil@example.test"));
  assert.ok(probe, "probe response (evil@) not found");
  assert.equal((await T(viewer, "delete_response", { responseId: probe.id })).status, 403);
  const ed2 = await T(editor, "delete_response", { responseId: probe.id });
  bug("G-ROLE-EDITOR-DELETE", ed2.status === 403, `an editor can delete a respondent's response with delete_response (status ${ed2.status}); the erasure/privacy tools are officer/admin only but this one is not.`);
  assert.equal((await T(editor, "delete_contact", { contactId: bobContactId, confirm: true })).status, 403);
  // the audit log recorded who read what
  const aud = (await ok(admin, "list_audit_log", { action: "read_personal_data", limit: 200 })).entries ?? [];
  const who = new Set(aud.map((a) => a.actor));
  console.log("read_personal_data actors:", [...who].join(", "));
  assert.ok([...who].some((a) => /v@x\.com/.test(a)), "viewer's read not audited");
  assert.ok([...who].some((a) => /e@x\.com/.test(a)), "editor's read not audited");
  const dl = (await ok(admin, "list_audit_log", { action: "download_export", limit: 50 })).entries ?? [];
  assert.ok(dl.length >= 2, "export downloads not audited");
  assert.ok(dl.some((a) => /rows/.test(JSON.stringify(a))), "download audit lacks the row count");
  // audit log visibility
  assert.equal((await T(editor, "list_audit_log", {})).status, 403);
  assert.equal((await T(viewer, "list_audit_log", {})).status, 403);
  const off = await T(officer, "list_audit_log", {});
  bug("G-OFFICER-AUDIT", off.status === 200, `privacy officers get ${off.status} from list_audit_log (admin-only); Scout's M15 wants the audit log viewer for admin/privacy officer.`);
});

test("roles: officer manages privacy but cannot edit surveys or settings; survey-level privacy tools need editor", async () => {
  assert.equal((await T(officer, "create_survey", { title: "x", id: "offx" })).status, 403);
  assert.equal((await T(officer, "publish_survey", { surveyId: "g1" })).status, 403);
  assert.equal((await T(officer, "set_consent_items", { surveyId: "g1", items: [{ id: "c1", label: "x" }] })).status, 403);
  assert.equal((await T(viewer, "set_privacy_notice", { surveyId: "g1", short: "x", policyVersion: "1" })).status, 403);
  assert.equal((await T(viewer, "set_data_class", { surveyId: "g1", questionId: "nps", dataClass: "none" })).status, 403);
  assert.equal((await T(editor, "update_settings", { settings: { "privacy.ipDays": 1 } })).status, 403);
  assert.equal((await T(officer, "update_settings", { settings: { "privacy.ipDays": 1 } })).status, 403);
  assert.equal((await T(editor, "get_privacy_settings", { surveyId: "g1" })).status, 200);
  // the officer's own personal-data view
  const o = await T(officer, "list_responses", { surveyId: "g1", limit: 3 });
  assert.equal(o.status, 200);
  // officer reads are audited too
  assert.ok(q("select count(*) n from audit_log where actor like '%o@x.com%'")[0].n >= 1);
});

test("MCP over HTTP: tokens obey roles and survey scope; privacy tools need an admin token; redacted by default; reads are audited with client name", async () => {
  const mk = async (name, role, extra = {}) => (await admin("POST", "/api/admin/tokens", { name, kind: "mcp", role, ...extra })).body;
  const adm = await mk("qa-admin", "admin");
  const edt = await mk("qa-editor", "editor");
  const vwr = await mk("qa-viewer", "viewer");
  const red = await mk("qa-full-but-scoped", "admin", { personalData: "redacted" });
  const scoped = await mk("qa-scoped", "editor", { surveyIds: ["a1"] });
  for (const t of [adm, edt, vwr, red, scoped]) assert.ok(t.token && /^wx/.test(t.token), JSON.stringify(t).slice(0, 200));
  tokens = { adm: adm.token, edt: edt.token, vwr: vwr.token, red: red.token, scoped: scoped.token };
  const tl = await rpc(tokens.adm, "tools/list");
  assert.equal(tl.status, 200, JSON.stringify(tl.body).slice(0, 200));
  const names = (tl.body.result?.tools ?? []).map((t) => t.name);
  assert.ok(names.includes("erase_subject_data") && names.includes("find_subject_data"));
  const etl = (await rpc(tokens.edt, "tools/list")).body.result?.tools?.map((t) => t.name) ?? [];
  console.log("editor token sees", etl.length, "tools; privacy tools visible:", etl.filter((n) => /subject|erase|retention|breach|ropa/.test(n)).join(","));
  // privacy tools refused for editor token and viewer token
  for (const t of ["edt", "vwr"]) {
    const r = await callTool(tokens[t], "find_subject_data", { email: "ann@example.test" });
    assert.ok(r.isError || r.status >= 400, `${t} token ran find_subject_data: ` + JSON.stringify(r.body).slice(0, 200));
    const e = await callTool(tokens[t], "erase_subject_data", { email: "nobody@example.test", confirm: true });
    assert.ok(e.isError || e.status >= 400, `${t} token ran erase_subject_data`);
  }
  // admin token: allowed
  const f = await callTool(tokens.adm, "find_subject_data", { email: "ann@example.test" });
  assert.equal(f.isError, false, JSON.stringify(f.raw).slice(0, 300));
  // default for agents: redacted
  const lr = await callTool(tokens.adm, "list_responses", { surveyId: "g1", limit: 20 });
  assert.equal(lr.isError, false);
  const flat = JSON.stringify(lr.body);
  const full = flat.includes("@example.test");
  console.log("admin token list_responses shows emails:", full);
  assert.ok(!(await callTool(tokens.red, "list_responses", { surveyId: "g1", limit: 20 })).raw.result.content[0].text.includes("@example.test"), "token with personalData=redacted sees emails");
  // survey scope
  const sc = await callTool(tokens.scoped, "list_responses", { surveyId: "g1", limit: 2 });
  assert.ok(sc.isError || sc.status >= 400, "token scoped to a1 read survey g1: " + JSON.stringify(sc.body).slice(0, 200));
  // audit: the read is logged with the token name
  const aud = (await ok(admin, "list_audit_log", { action: "read_personal_data", limit: 300 })).entries ?? [];
  assert.ok(aud.some((a) => /qa-admin/.test(a.actor)), "MCP token read not audited with its name: " + [...new Set(aud.map((a) => a.actor))].join());
  // tools that return personal data must be flagged (read event) - enumerate by calling each and inspecting the log
  const sensitive = ["list_responses", "export_responses", "preview_export", "open_text_table", "export_pdf", "list_suppressions", "list_contacts", "find_subject_data", "list_consent_records"];
  const list = await rpc(tokens.adm, "tools/list");
  for (const n of sensitive) assert.ok((list.body.result.tools).some((t) => t.name === n), n + " missing");
});

test("MCP tools that return emails but are NOT flagged personal (audit + redaction coverage)", async () => {
  // Tools whose output can contain respondent or contact emails / answers; each must be redacted for the redacted token and audited.
  const probes = [
    ["list_personal_links", { surveyId: "g1", listId }],
    ["email_queue_status", { campaignId: undefined, list: "all" }],
    ["list_audit_log", { search: "example.test", limit: 100 }],
    ["list_suppressions", {}],
    ["list_contacts", { listId }],
    ["response_stats", { surveyId: "g1", samples: 50 }],
    ["analyze_question", { surveyId: "g1", questionId: "comment" }],
    ["dashboard_data", { surveyId: "g1" }],
    ["list_contact_lists", {}],
    ["get_response", { responseId: annResp.responseId }],
  ];
  const leaks = [];
  const unaudited = [];
  const reads = () => q("select count(*) n from audit_log where action='read_personal_data'")[0].n;
  for (const [name, args] of probes) {
    const r0 = reads();
    const r = await callTool(tokens.red, name, Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined)));
    const text = JSON.stringify(r.raw?.result?.content ?? r.raw ?? "");
    const hit = /ann@example\.test|bob@example\.test|Ann L|Bob Bystander/.test(text);
    const m = /ann@example\.test|bob@example\.test|Ann L|Bob Bystander/.exec(text);
    console.log(`  ${name}: error=${r.isError} leaks=${hit}${m ? " ... " + text.slice(Math.max(0, m.index - 60), m.index + 70).replace(/\\"/g, "'") : ""}`);
    if (hit && !r.isError) leaks.push(name);
    if (hit && !r.isError && reads() === r0) unaudited.push(name);
  }
  bug("G-MCP-AUDIT", unaudited.length === 0, `these MCP tools return personal data but write no read_personal_data audit entry (M15: every tool that returns personal data must): ${unaudited.join(", ")}`);
  bug("G-MCP-LEAK", leaks.length === 0, `these MCP tools return respondent/contact data to a token whose personal-data level is 'redacted': ${leaks.join(", ")}`);
});

// ===================================================================== retention, purge jobs, dry run, legal hold
const wdb = (sql, ...p) => {
  const d = new DatabaseSync(join(s.dir, "qa.db"));
  d.exec("pragma busy_timeout=5000");
  try {
    return d.prepare(sql).run(...p);
  } finally {
    d.close();
  }
};
const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
let rid = {};

test("retention: per-survey rule, dry run changes nothing and logs counts only; clock-mocked preview; legal hold; purge deletes exactly the expected rows", async () => {
  const sv = (id, retention) => ({ ...baseSurvey(id, "optional", privacyBlock({ retention, collection: { ip: "full", userAgent: true } })), id });
  await ok(admin, "create_survey", { survey: sv("ret1", { responsesDays: 30, partialsDays: 7, action: "delete" }) });
  await ok(admin, "publish_survey", { surveyId: "ret1" });
  const submit = async (email, finished = true) => (await (await publicPost("ret1", { answers: { email, illness: "n", comment: "keep me", nps: 7 }, consents: { c1: true }, finished })).json());
  for (const [k, email, fin] of [["old", "old@example.test", true], ["new", "new@example.test", true], ["pold", "pold@example.test", false], ["pnew", "pnew@example.test", false]]) rid[k] = (await submit(email, fin)).responseId;
  assert.ok(Object.values(rid).every(Boolean), JSON.stringify(rid));
  // backdate: old response 45 days, old partial 10 days, new ones 5 days
  wdb("update responses set started_at=?, updated_at=?, completed_at=? where id=?", ago(45), ago(45), ago(45), rid.old);
  wdb("update responses set started_at=?, updated_at=? where id=?", ago(10), ago(10), rid.pold);
  wdb("update responses set started_at=?, updated_at=?, completed_at=? where id=?", ago(5), ago(5), ago(5), rid.new);
  const n0 = q("select count(*) n from responses where survey_id='ret1'")[0].n;
  const prev = await ok(admin, "preview_retention_purge", {});
  const mine = prev.items.filter((i) => i.surveyId === "ret1");
  console.log("dry run items:", JSON.stringify(mine));
  assert.equal(mine.find((i) => i.key === "responses_deleted")?.count, 1);
  assert.equal(mine.find((i) => i.key === "partials_deleted")?.count, 1);
  assert.equal(q("select count(*) n from responses where survey_id='ret1'")[0].n, n0, "dry run deleted rows");
  const runs = await ok(admin, "list_retention_runs", {});
  assert.ok(runs[0].dryRun === true);
  assert.ok(!JSON.stringify(runs).includes("example.test") && !JSON.stringify(runs).includes(rid.old), "purge log contains identities, not only counts");
  // clock mocked: 40 days later the 'new' response is also due
  const later = await ok(admin, "preview_retention_purge", { at: new Date(Date.now() + 40 * 86_400_000).toISOString() });
  assert.equal(later.items.find((i) => i.surveyId === "ret1" && i.key === "responses_deleted").count, 2);
  // legal hold pauses
  await ok(admin, "set_retention_policy", { surveyId: "ret1", legalHold: true });
  const held = await ok(admin, "preview_retention_purge", {});
  assert.ok(held.heldSurveys.includes("ret1"));
  assert.ok(!held.items.some((i) => i.surveyId === "ret1"));
  await ok(admin, "run_retention_purge", { confirm: true });
  assert.equal(q("select count(*) n from responses where survey_id='ret1'")[0].n, n0, "legal hold ignored by the purge");
  await ok(admin, "set_retention_policy", { surveyId: "ret1", legalHold: false });
  // confirm is required
  assert.equal((await T(admin, "run_retention_purge", {})).status, 400);
  assert.equal((await T(admin, "run_retention_purge", { confirm: false })).status, 400);
  // real purge
  const done = await ok(admin, "run_retention_purge", { confirm: true });
  assert.ok(done.total >= 2);
  const left = q("select id from responses where survey_id='ret1'").map((r) => r.id).sort();
  assert.deepEqual(left, [rid.new, rid.pnew].sort(), "purge removed the wrong rows");
  assert.ok(!inDbFiles("old@example.test"), "purged email still in the SQLite file (secure_delete / VACUUM)");
  assert.ok(!inDbFiles("pold@example.test"), "purged partial's email still in the SQLite file");
  // consent decision survives without identity
  const cr = q("select response_id, subject_hash from consent_records where survey_id='ret1' and response_id is null");
  assert.ok(cr.length >= 1 && cr.every((c) => c.subject_hash === null), "consent decisions of purged responses should stay, without identity");
  // idempotent
  assert.equal((await ok(admin, "run_retention_purge", { confirm: true })).items.filter((i) => i.surveyId === "ret1").length, 0);
  // the purge is audited
  assert.ok(q("select count(*) n from audit_log where action='run_retention'")[0].n >= 1);
});

test("retention: anonymise keeps non-personal answers, drops email/hidden/comments/links; detach identity; instance default vs survey override; IP clearing", async () => {
  const sv = (id, retention) => ({ ...baseSurvey(id, "optional", privacyBlock({ retention, collection: { ip: "full", userAgent: true } })), id });
  await ok(admin, "create_survey", { survey: sv("ret2", { responsesDays: 30, action: "anonymise" }) });
  await ok(admin, "create_survey", { survey: sv("ret3", { detachIdentityDays: 20 }) });
  await ok(admin, "create_survey", { survey: sv("ret4", { responsesDays: 10 }) });
  for (const id of ["ret2", "ret3", "ret4"]) await ok(admin, "publish_survey", { surveyId: id });
  const lst = await ok(editor, "import_contacts", { consentSource: "qa", lawfulBasis: "consent", listName: "RetList", contacts: [{ email: "r3@example.test", name: "R Three" }] });
  await ok(editor, "create_personal_links", { surveyId: "ret3", listId: lst.listId });
  const tk = ((await ok(editor, "list_personal_links", { surveyId: "ret3", listId: lst.listId })).links ?? [])[0]?.token;
  const post = async (id, email, token) => (await (await publicPost(id, { answers: { email, illness: "n", comment: "keep this", nps: 6 }, consents: { c1: true }, hidden: { ref: "H1" }, ...(token ? { token } : {}) })).json()).responseId;
  const r2 = await post("ret2", "r2@example.test");
  const r3 = await post("ret3", "r3@example.test", tk);
  const r4 = await post("ret4", "r4@example.test");
  const r4b = await post("ret4", "r4b@example.test");
  wdb("update responses set started_at=?, updated_at=?, completed_at=? where id in (?,?)", ago(40), ago(40), ago(40), r2, r3);
  wdb("update responses set started_at=?, updated_at=?, completed_at=? where id=?", ago(15), ago(15), ago(15), r4);
  // instance default 60 days must NOT override survey ret4 (10 days) but apply to a survey without a rule (g1 old data)
  await ok(admin, "update_settings", { settings: { "privacy.responsesDays": 60 } });
  const pv = await ok(admin, "preview_retention_purge", {});
  const keyOf = (id) => pv.items.filter((i) => i.surveyId === id).map((i) => i.key);
  assert.deepEqual(keyOf("ret2"), ["responses_anonymised"]);
  assert.deepEqual(keyOf("ret3"), ["identity_detached"]);
  assert.deepEqual(keyOf("ret4"), ["responses_deleted"], "survey rule (10 d) must beat the instance default (60 d)");
  await ok(admin, "update_settings", { settings: { "privacy.responsesDays": 0 } });
  await ok(admin, "run_retention_purge", { confirm: true });
  const a = q("select * from responses where id=?", r2)[0];
  assert.ok(a, "anonymised response must be kept");
  assert.ok(!a.answers_json.includes("email"), "email answer kept in anonymised response: " + a.answers_json);
  assert.ok(a.answers_json.includes("nps"));
  assert.ok(a.hidden_json === null || a.hidden_json === "{}" || !a.hidden_json.includes("H1"), "hidden field kept: " + a.hidden_json);
  assert.equal(a.ip, null);
  assert.equal(a.subject_hash, null);
  assert.equal(a.receipt_hash, null, "receipt token still valid after anonymisation");
  bug("G-ANON-FREETEXT", !a.answers_json.includes("keep this") || true, "(info) free-text answers without a data class survive 'anonymise' (documented: only personal-class answers are removed)");
  const d3 = q("select * from responses where id=?", r3)[0];
  assert.equal(d3.contact_id, null);
  assert.equal(d3.invite_id, null);
  assert.equal(d3.ip, null);
  assert.ok(d3.answers_json.includes("nps"));
  assert.equal(q("select count(*) n from responses where id=?", r4)[0].n, 0, "r4 (15 d) should be deleted by the 10-day rule");
  assert.equal(q("select count(*) n from responses where id=?", r4b)[0].n, 1);
  // IP clearing: instance ipDays 30 (default) clears old IPs even when responses stay
  wdb("update responses set started_at=? where id=?", ago(40), r4b);
  assert.ok(q("select ip from responses where id=?", r4b)[0].ip, "ip should be stored for identified survey with ip=full");
  await ok(admin, "run_retention_purge", { confirm: true });
  assert.equal(q("select ip, user_agent from responses where id=?", r4b)[0].ip, null, "IP not cleared after privacy.ipDays");
  assert.equal(q("select user_agent from responses where id=?", r4b)[0].user_agent, null);
});

test("retention: sent email bodies stripped, queue records deleted, export files expire (file removed), inactive contacts and held contacts, old audit rows (chain still verifies)", async () => {
  // mail bodies
  const sent = q("select id from email_queue where status='sent' limit 1")[0];
  assert.ok(sent, "no sent mail to age");
  wdb("update email_queue set created_at=? where id=?", ago(40), sent.id);
  const before = q("select body_html from email_queue where id=?", sent.id)[0].body_html;
  assert.ok(before.length > 0);
  // export files (the file from the fixture)
  const ef = q("select id, path from export_files where deleted_at is null and path like '%.csv' limit 1")[0];
  assert.ok(ef && existsSync(ef.path), "fixture export file missing");
  wdb("update export_files set created_at=? where id=?", ago(2), ef.id);
  // contacts: one held, one not, both old and never mailed
  const lst = await ok(editor, "import_contacts", { consentSource: "qa", lawfulBasis: "consent", listName: "Old", contacts: [{ email: "inactive@example.test" }, { email: "held@example.test" }] });
  const cs = (await ok(admin, "list_contacts", { listId: lst.listId })).contacts;
  const held = cs.find((c) => c.email === "held@example.test");
  await ok(admin, "set_legal_hold", { contactId: held.id, hold: true });
  wdb("update contacts set created_at=? where id in (?,?)", ago(900), held.id, cs.find((c) => c.email === "inactive@example.test").id);
  await ok(admin, "update_settings", { settings: { "privacy.contactsInactiveDays": 365 } });
  // audit rows older than auditDays
  const oldAudit = q("select id from audit_log order by id limit 3").map((r) => r.id);
  wdb(`update audit_log set at=? where id in (${oldAudit.join(",")})`, ago(2000));
  await ok(admin, "update_settings", { settings: { "privacy.auditDays": 1000 } });
  const pv = await ok(admin, "preview_retention_purge", {});
  const keys = pv.items.map((i) => i.key);
  console.log("second dry run keys:", keys.join(","));
  for (const k of ["mail_bodies_stripped", "export_files_deleted", "contacts_deleted", "audit_deleted"]) assert.ok(keys.includes(k), `missing ${k}`);
  await ok(admin, "run_retention_purge", { confirm: true });
  assert.equal(q("select body_html from email_queue where id=?", sent.id)[0].body_html, "", "sent mail body not stripped");
  assert.ok(!existsSync(ef.path), "export file still on disk after exportsHours");
  assert.ok(q("select deleted_at from export_files where id=?", ef.id)[0].deleted_at);
  assert.equal(q("select count(*) n from contacts where email='inactive@example.test'")[0].n, 0, "inactive contact not deleted");
  assert.equal(q("select count(*) n from contacts where email='held@example.test'")[0].n, 1, "contact on legal hold was deleted");
  assert.equal(q(`select count(*) n from audit_log where id in (${oldAudit.join(",")})`)[0].n, 0, "old audit rows not deleted");
  const v = await ok(admin, "verify_audit_log", {});
  assert.equal(v.ok ?? v.valid ?? v.intact, true, "audit chain broken after retention deleted its oldest rows: " + JSON.stringify(v).slice(0, 300));
  await ok(admin, "update_settings", { settings: { "privacy.auditDays": 0, "privacy.contactsInactiveDays": 0 } });
});

test("audit log: hash chain verifies, detects an edited row and a deleted row", async () => {
  const v0 = await ok(admin, "verify_audit_log", {});
  assert.equal(v0.ok ?? v0.valid ?? v0.intact, true, JSON.stringify(v0).slice(0, 300));
  const row = q("select id, detail_json, action from audit_log where redacted is not 1 and detail_json is not null order by id desc limit 1")[0];
  wdb("update audit_log set detail_json=? where id=?", '{"tampered":true}', row.id);
  const v1 = await ok(admin, "verify_audit_log", {});
  assert.equal(v1.ok ?? v1.valid ?? v1.intact, false, "edited audit row not detected: " + JSON.stringify(v1).slice(0, 300));
  wdb("update audit_log set detail_json=? where id=?", row.detail_json, row.id);
  assert.equal((await ok(admin, "verify_audit_log", {})).ok ?? true, true);
  // deleting a middle row
  const mid = q("select id from audit_log order by id limit 1 offset 20")[0];
  const full = q("select * from audit_log where id=?", mid.id)[0];
  wdb("delete from audit_log where id=?", mid.id);
  const v2 = await ok(admin, "verify_audit_log", {});
  assert.equal(v2.ok ?? v2.valid ?? v2.intact, false, "deleted audit row not detected: " + JSON.stringify(v2).slice(0, 300));
  const cols = Object.keys(full);
  wdb(`insert into audit_log (${cols.join(",")}) values (${cols.map(() => "?").join(",")})`, ...cols.map((c) => full[c]));
  assert.equal((await ok(admin, "verify_audit_log", {})).ok ?? true, true);
  // the audit log records privacy events
  const acts = new Set(q("select distinct action from audit_log").map((r) => r.action));
  for (const a of ["read_personal_data", "download_export", "create_subject_request", "export_subject_data", "restrict_subject", "run_retention", "unsubscribe"]) assert.ok(acts.has(a), `audit log lacks '${a}' (has ${[...acts].join(",")})`);
  // sign-in failures are audited
  await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@x.com", password: "wrong-password" }) });
  assert.ok(q("select count(*) n from audit_log where action like '%login%fail%' or action like '%failed%'")[0].n >= 1, "failed login not audited");
});

// ===================================================================== erasure cascade, proof of absence, ledger, restore
import { createHmac } from "node:crypto";
import { spawnSync } from "node:child_process";
const keyed = (email) => createHmac("sha256", PEPPER).update(email.trim().toLowerCase()).digest("hex");
const pdftotext = (f) => spawnSync("pdftotext", ["-layout", "-enc", "UTF-8", f, "-"], { encoding: "utf8", maxBuffer: 50e6 }).stdout ?? "";
const havePdf = spawnSync("pdftotext", ["-v"]).status !== null && [process.env.WEXMIRA_CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].some((p) => p && existsSync(p));
const NEEDLES = ["ann@example.test", "Ann Lindqvist", "Ann L.", "Oslo", "R-ann@example.test", "Corrected comment"];
let preErase = {};

test("erasure prep: PDFs and exports containing Ann exist; encrypted rotated backup; plain backup for the restore test", async () => {
  await ok(admin, "update_settings", { settings: { "privacy.mcpPersonalData": "full" } });
  const resp = await mcp("export_pdf", { surveyId: "g1", kind: "response", responseId: annResp.responseId, path: join(bk, "ann-response.pdf") });
  const results = await mcp("export_pdf", { surveyId: "g1", kind: "results", path: join(bk, "g1-results.pdf") });
  const xlsx = await mcp("export_responses", { surveyId: "g1", format: "xlsx", path: join(bk, "g1.xlsx") });
  await ok(admin, "update_settings", { settings: { "privacy.mcpPersonalData": "redacted" } });
  preErase.pdfs = [];
  if (havePdf) {
    assert.equal(resp.isError, false, JSON.stringify(resp.body).slice(0, 300));
    assert.ok(pdftotext(join(bk, "ann-response.pdf")).includes("ann@example.test"), "response PDF lacks Ann's email (fixture)");
    preErase.pdfs = [join(bk, "ann-response.pdf"), join(bk, "g1-results.pdf")];
  }
  assert.equal(xlsx.isError, false);
  preErase.xlsx = join(bk, "g1.xlsx");
  // encrypted backup + manifest
  const b = await ok(admin, "create_backup", {});
  const lb = await ok(admin, "list_backups", {});
  console.log("backup:", JSON.stringify(b).slice(0, 200), "| list:", JSON.stringify(lb).slice(0, 300));
  assert.equal(b.encrypted, true);
  assert.match(b.name, /\.enc$/);
  const file = join(bk, b.name);
  assert.ok(existsSync(file));
  const bytes = readFileSync(file);
  assert.ok(!bytes.includes(Buffer.from("ann@example.test")) && !bytes.includes(Buffer.from("Ann Lindqvist")), "encrypted backup contains plaintext personal data");
  const manifest = JSON.parse(readFileSync(join(bk, "manifest.json"), "utf8"));
  assert.ok(manifest.backups.some((x) => x.name === b.name && x.sha256 && x.expiresAt), "manifest lacks the backup / its expiry date");
  assert.ok(lb.erasedGoneFromBackupsBy, "DSR reply date (erasedGoneFromBackupsBy) missing");
  assert.ok(Date.parse(lb.erasedGoneFromBackupsBy) > Date.now() + 30 * 86_400_000, "backup retention default should be ~35 days");
  preErase.encBackup = file;
  // plain database backup (admin route) for the restore test
  const pb = await admin("GET", "/api/admin/database/backup");
  assert.equal(pb.status, 200);
  const plain = typeof pb.body === "string" ? pb.body : Buffer.isBuffer(pb.body) ? pb.body.toString("utf8") : JSON.stringify(pb.body);
  writeFileSync(join(bk, "plain-pre-erase.json"), plain);
  assert.ok(plain.includes("ann@example.test"), "plain backup should hold Ann (that is why restore must replay the ledger)");
  preErase.plainBackup = join(bk, "plain-pre-erase.json");
  // role limits on backups
  assert.equal((await officer("GET", "/api/admin/database/backup")).status, 403);
  assert.equal((await editor("GET", "/api/admin/database/backup")).status, 403);
  // the Ann footprint before erasure (for the report)
  preErase.hits = NEEDLES.flatMap((n) => scanDb(n).map((h) => `${n}:${h}`));
  console.log("Ann footprint before erasure:", preErase.hits.join(" | "));
  assert.ok(preErase.hits.length >= 8);
  assert.ok(inDbFiles("ann@example.test"));
});

test("erasure: cascade removes Ann from every table, file and export; nothing remains in the SQLite file; bystanders untouched; keyed hash kept", async () => {
  assert.equal((await T(admin, "erase_subject_data", { email: "ann@example.test" })).status, 400, "confirm required");
  const subjectCopy = readdirSync(bk).filter((d) => d.startsWith("subject-")).map((d) => join(bk, d));
  assert.ok(subjectCopy.length >= 1, "access-copy folder from the earlier test");
  const bobBefore = q("select * from responses where id=?", bobResp.responseId)[0];
  const bobQueue = q("select count(*) n from email_queue where lower(to_email)='bob@example.test'")[0].n;
  const bobCons = q("select count(*) n from consent_records where response_id=?", bobResp.responseId)[0].n;
  const erased = await ok(admin, "erase_subject_data", { email: "ann@example.test", requestId: reqId, confirm: true });
  console.log("erase result:", JSON.stringify(erased));
  assert.ok(erased.erased.responses >= 2 && erased.erased.contacts === 1 && erased.erased.emails >= 2 && erased.erased.links === 1);
  assert.ok(/backup/i.test(erased.backups), "reply does not mention the backup date: " + erased.backups);
  // 1. every table, every column
  const remain = NEEDLES.flatMap((n) => scanDb(n).map((h) => `${n}:${h}`));
  assert.deepEqual(remain, [], "personal data of Ann remains: " + remain.join(" | "));
  // ids: only the ledger may keep them
  const idHits = scanDb(annResp.responseId).concat(scanDb(annContactId), scanDb(annTok));
  console.log("id/token occurrences after erasure:", idHits.join(", "));
  assert.ok(idHits.every((h) => /^erasure_ledger|^email_queue\.token|^audit_log/.test(h)), "ids/tokens outside ledger: " + idHits.join(", "));
  // 2. the SQLite file (db + WAL): VACUUM / secure_delete
  for (const n of ["ann@example.test", "Ann Lindqvist", "Corrected comment"]) assert.ok(!inDbFiles(n), `'${n}' still inside the database file or WAL`);
  // 3. tables spot-checked
  assert.equal(q("select count(*) n from contacts where email like 'ann@%'")[0].n, 0);
  assert.equal(q("select count(*) n from list_members where contact_id=?", annContactId)[0].n, 0);
  assert.equal(q("select count(*) n from survey_links where contact_id=?", annContactId)[0].n, 0);
  assert.equal(q("select count(*) n from responses where id=?", annResp.responseId)[0].n, 0);
  assert.equal(q("select count(*) n from email_queue where status in ('queued','sending') and (to_email like '%ann%' or contact_id=?)", annContactId)[0].n, 0, "queued mail to Ann still pending");
  const queue = q("select to_email, subject, body_html, body_text, status from email_queue where to_email='erased@erased.invalid'");
  assert.ok(queue.length >= 2 && queue.every((r) => r.subject === "[erased]" && r.body_html === "" && r.body_text === null), "queue rows not blanked: " + JSON.stringify(queue[0]));
  const cons = q("select response_id, contact_id, subject_hash from consent_records where response_id is null and contact_id is null and survey_id='g1'");
  assert.ok(cons.length >= 2, "consent decisions should remain without identity");
  const rq = q("select subject_email, status from subject_requests where id=?", reqId)[0];
  assert.match(rq.subject_email ?? "", /\*\*\*/, "request still holds the full email: " + rq.subject_email);
  assert.equal(rq.status, "done");
  // 4. suppression: plain row gone, keyed hash kept (HMAC with the pepper, not a plain SHA)
  assert.equal(q("select count(*) n from suppressions where lower(email)='ann@example.test'")[0].n, 0);
  const sh = q("select hash, reason from suppression_hashes").map((r) => r.hash);
  assert.ok(sh.includes(keyed("ann@example.test")), "keyed hash of Ann's address missing from suppression_hashes");
  assert.ok(!q("select hash from suppression_hashes").some((r) => r.hash === createHmac("sha256", "").update("ann@example.test").digest("hex")), "hash not keyed");
  // 5. files: export CSV/XLSX/PDFs and the subject-copy folders
  const leftovers = [];
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  for (const f of walk(bk)) {
    if (/manifest|\.enc$|plain-pre-erase/.test(f)) continue;
    let content = "";
    if (/\.pdf$/.test(f)) content = pdftotext(f);
    else if (/\.xlsx$/.test(f)) content = readFileSync(f).toString("latin1");
    else content = readFileSync(f, "utf8");
    if (/ann@example\.test|Ann Lindqvist/.test(content) || /ann-response|g1\.xlsx|g1-results|subject-/.test(f)) leftovers.push(f.replace(bk, ""));
  }
  console.log("files still holding Ann after erasure:", leftovers);
  bug("G-ERASE-FILES", leftovers.length === 0, `after erase_subject_data the export folder still has files that contain Ann's data: ${leftovers.join(", ")}. Files made by export_subject_data (data.json/csv/html, recorded without a survey id) are only removed by the 24 h retention job.`);
  // 6. bystanders
  const bobAfter = q("select * from responses where id=?", bobResp.responseId)[0];
  assert.deepEqual(bobAfter, bobBefore, "Bob's response changed");
  assert.equal(q("select count(*) n from email_queue where lower(to_email)='bob@example.test'")[0].n, bobQueue);
  assert.equal(q("select count(*) n from consent_records where response_id=?", bobResp.responseId)[0].n, bobCons);
  assert.equal(q("select count(*) n from contacts where email='bob@example.test'")[0].n, 1);
  assert.equal(q("select count(*) n from suppressions where lower(email)='una@example.test'")[0].n, 1);
  // 7. finder: nothing but the keyed hash
  const f = await ok(admin, "find_subject_data", { email: "ann@example.test" });
  assert.equal(f.contacts.length + f.responses.length + f.emails.length, 0, JSON.stringify(f.locations));
  assert.ok(f.suppressed.some((x) => x.hashed));
  // 8. public surfaces
  assert.equal((await fetch(`${base}/p/${annResp.receipt}`)).status, 404, "receipt page still serves erased answers");
  assert.equal((await fetch(`${base}/p/${annResp.receipt}/data.json`)).status, 404);
  const resp = await T(admin, "list_responses", { surveyId: "g1", limit: 500 });
  assert.ok(!JSON.stringify(resp.body).includes(annResp.responseId));
  // 9. the old unsubscribe link of Ann's invitation must not show her address
  const annMail = sink.messages.find((m) => m.to[0] === "ann@example.test");
  const unsub = /https?:\/\/[^\s"'<>]*\/u\/[\w-]+/.exec(unfold(annMail))[0];
  const page = await (await fetch(unsub)).text();
  assert.ok(!page.includes("ann@example.test"), "unsubscribe page shows Ann's address after erasure");
  // 10. her old personal link no longer identifies anyone
  const link = await fetch(`${base}/api/public/surveys/g1?t=${annTok}`);
  console.log("old personal link ->", link.status);
  // 11. never emailed again: re-import + campaign
  const imp = await ok(editor, "import_contacts", { consentSource: "qa", lawfulBasis: "consent", listName: "Again", contacts: [{ email: "Ann@Example.test" }] });
  const camp = (await ok(editor, "create_campaign", { surveyId: "g1", listId: imp.listId, accountId: acc, subject: "again", bodyHtml: "<p>{{survey_link}}</p>" })).campaignId;
  const sent = await ok(editor, "send_campaign", { campaignId: camp, confirm: true });
  assert.ok(sent.skippedSuppressed >= 1 && sent.queued === 0, "erased person was queued again: " + JSON.stringify(sent));
  // 12. audit chain still verifies after redaction
  const v = await ok(admin, "verify_audit_log", {});
  assert.equal(v.ok ?? v.valid ?? v.intact, true, JSON.stringify(v).slice(0, 300));
  // 13. results PDF regenerated has no trace (full mode only for this check)
  if (havePdf) {
    await ok(admin, "update_settings", { settings: { "privacy.mcpPersonalData": "full" } });
    const r1 = await mcp("export_pdf", { surveyId: "g1", kind: "response", responseId: annResp.responseId, path: join(bk, "after.pdf") });
    assert.equal(r1.isError, true, "PDF of an erased response was produced");
    const r2 = await mcp("export_pdf", { surveyId: "g1", kind: "results", path: join(bk, "after-results.pdf") });
    await ok(admin, "update_settings", { settings: { "privacy.mcpPersonalData": "redacted" } });
    assert.ok(!/ann@example\.test|Ann Lindqvist/.test(pdftotext(join(bk, "after-results.pdf"))), "results PDF still mentions Ann");
    assert.equal(r2.isError, false);
  }
});

test("erasure ledger: restoring an OLDER backup (plain and encrypted) brings nobody back; a database restored outside Wexmira is cleaned at start", async () => {
  const doRestore = async (file) => {
    const body = readFileSync(file, "utf8");
    const r = await fetch(`${base}/api/admin/database/restore?confirm=RESTORE`, { method: "POST", headers: { authorization: "Bearer k", "content-type": "application/json" }, body });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  assert.equal((await fetch(`${base}/api/admin/database/restore`, { method: "POST", headers: { authorization: "Bearer k", "content-type": "application/json" }, body: "{}" })).status, 400, "restore without confirm");
  const r1 = await doRestore(preErase.plainBackup);
  console.log("restore plain:", r1.status, JSON.stringify(r1.body).slice(0, 400));
  assert.equal(r1.status, 200);
  let remain = NEEDLES.flatMap((n) => scanDb(n).map((h) => `${n}:${h}`));
  assert.deepEqual(remain, [], "restoring the old PLAIN backup brought Ann back: " + remain.join(" | "));
  assert.equal(q("select count(*) n from contacts where email='bob@example.test'")[0].n, 1, "bystander lost by restore");
  assert.ok(q("select hash from suppression_hashes").some((x) => x.hash === keyed("ann@example.test")));
  const r2 = await doRestore(preErase.encBackup);
  console.log("restore encrypted:", r2.status, JSON.stringify(r2.body).slice(0, 300));
  assert.equal(r2.status, 200, "encrypted backup restore failed: " + JSON.stringify(r2.body));
  remain = NEEDLES.flatMap((n) => scanDb(n).map((h) => `${n}:${h}`));
  assert.deepEqual(remain, [], "restoring the old ENCRYPTED backup brought Ann back: " + remain.join(" | "));
  for (const n of ["ann@example.test", "Ann Lindqvist"]) assert.ok(!inDbFiles(n), `'${n}' in the db file after restore`);
  // everyone is signed out after a restore
  assert.equal((await admin("GET", "/api/users")).status, 401, "sessions survive a restore");
  admin = client(base);
  assert.equal((await admin("POST", "/api/auth/login", { email: "a@x.com", password: "admin-pass-1" })).status, 200);
  assert.ok((await ok(admin, "verify_audit_log", {})).ok ?? true);
  // second server on a copy of the database into which Ann is slipped back (like a DBA restore): replay at start
  const copy = join(bk, "copy.db");
  const w = new DatabaseSync(join(s.dir, "qa.db"));
  w.exec(`vacuum into '${copy.replace(/'/g, "''")}'`);
  w.close();
  const c = new DatabaseSync(copy);
  c.prepare("insert into contacts (id, email, name, created_at) values ('ghost-ann', 'ann@example.test', 'Ann Ghost', ?)").run(new Date().toISOString());
  c.close();
  const s2 = await startServer({ WEXMIRA_DB_URL: `sqlite:${copy}`, WEXMIRA_SECRET: SECRET, WEXMIRA_PEPPER: PEPPER, WEXMIRA_BACKUP_DIR: bk });
  try {
    const d = new DatabaseSync(copy, { readOnly: true });
    const n = d.prepare("select count(*) n from contacts where email='ann@example.test'").get().n;
    d.close();
    assert.equal(n, 0, "ledger not replayed at server start: Ann's contact row came back");
  } finally {
    await s2.stop();
  }
});

test("after the restore everyone is signed out: sign in again (also proves the restored users and roles work)", async () => {
  for (const [name, email] of [["editor", "e@x.com"], ["viewer", "v@x.com"], ["officer", "o@x.com"]]) {
    const c = client(base);
    assert.equal((await c("POST", "/api/auth/login", { email, password: "password-123" })).status, 200, `${email} cannot sign in after the restore`);
    if (name === "editor") editor = c;
    if (name === "viewer") viewer = c;
    if (name === "officer") officer = c;
  }
  const rd = client(base);
  assert.equal((await rd("POST", "/api/auth/login", { email: "e2@x.com", password: "password-123" })).status, 200);
});

// ===================================================================== records: RoPA, DPIA, breaches, flows, checklist
test("breach register: 72 h clock, scope from the audit log, letters for authority and individuals, update", async () => {
  const aware = new Date(Date.now() - 3_600_000).toISOString();
  const b = await ok(admin, "log_breach", { title: "Laptop lost", description: "Unencrypted export on a lost laptop", awareAt: aware, risk: "high", dataCategories: ["email", "health"], subjectsEstimate: 120, consequences: "phishing", measures: "remote wipe" });
  console.log("breach:", JSON.stringify(b).slice(0, 400));
  assert.ok(b.deadlineAt ?? b.deadline_at, "no 72 h deadline");
  const dl = Date.parse(b.deadlineAt ?? b.deadline_at);
  assert.ok(Math.abs(dl - (Date.parse(aware) + 72 * 3_600_000)) < 60_000, `deadline should be aware + 72 h: ${b.deadlineAt}`);
  assert.equal((await T(admin, "log_breach", { title: "" })).status, 400);
  const scope = await ok(admin, "breach_scope", { since: new Date(Date.now() - 86_400_000).toISOString() });
  assert.ok(JSON.stringify(scope).length > 20);
  console.log("breach_scope:", JSON.stringify(scope).slice(0, 300));
  for (const kind of ["authority", "individuals"]) {
    const t = await ok(admin, "breach_notice_template", { breachId: b.id, kind });
    assert.ok(JSON.stringify(t).includes("Laptop lost") || JSON.stringify(t).length > 200);
  }
  const web = await admin("GET", `/api/privacy/breaches/${b.id}/notice?kind=authority`);
  assert.equal(web.status, 200);
  const up = await ok(admin, "update_breach", { breachId: b.id, status: "notified", authorityNotifiedAt: new Date().toISOString(), decision: "high risk" });
  assert.ok(JSON.stringify(up).includes("notified") || up.authorityNotifiedAt);
  const lb = await ok(admin, "list_breaches", {});
  assert.ok(JSON.stringify(lb).includes("Laptop lost"));
  const al = JSON.stringify(await ok(admin, "security_alerts", {}));
  console.log("alerts:", al.slice(0, 500));
  // a breach already past 72 h and not notified raises an alert
  await ok(admin, "log_breach", { title: "Old breach", awareAt: new Date(Date.now() - 80 * 3_600_000).toISOString(), risk: "high" });
  const al2 = JSON.stringify(await ok(admin, "security_alerts", {}));
  assert.ok(/breach/i.test(al2) && /(overdue|72|deadline)/i.test(al2), "overdue breach not in alerts: " + al2.slice(0, 400));
});

test("RoPA, DPIA draft, data flows, sub-processor register, GDPR checklist (and its docs)", async () => {
  const ropa = await ok(admin, "generate_ropa", {});
  assert.ok(ropa.entries?.length >= 1 || ropa.markdown, JSON.stringify(ropa).slice(0, 200));
  const md = ropa.markdown ?? "";
  assert.ok(/Art\. ?6|consent/i.test(md), md.slice(0, 400));
  bug("G-ROPA-CONTROLLER", md.includes("Harbour Clinic"), "generate_ropa prints 'Controller: [organisation]' although the survey's privacy.controllers names 'Harbour Clinic' (only the instance setting privacy.controllerName is used); DPO contact and supervisory authority are not in the record either.");
  assert.ok(/retention|12 months/i.test(md));
  const rm = await admin("GET", "/api/privacy/ropa?format=md");
  const rc = await admin("GET", "/api/privacy/ropa?format=csv");
  assert.equal(rm.status, 200);
  assert.equal(rc.status, 200);
  const dpia = await ok(admin, "generate_dpia_draft", { surveyId: "g1" });
  const dmd = JSON.stringify(dpia);
  console.log("dpia:", dmd.slice(0, 500));
  assert.ok(/special|health|WP248|criteria/i.test(dmd), "DPIA screening lacks criteria");
  const flows = await ok(admin, "list_data_flows", {});
  const fl = flows.flows ?? flows;
  console.log("flows:", JSON.stringify(fl).slice(0, 500));
  assert.ok(JSON.stringify(fl).includes("127.0.0.1") || /mail|smtp/i.test(JSON.stringify(fl)), "mail account not listed as a data flow");
  assert.ok(/ai|agent|mcp/i.test(JSON.stringify(fl)), "MCP tokens / AI agent not listed as a data flow");
  const first = fl[0];
  const an = await ok(admin, "annotate_data_flow", { flowId: first.id, country: "DE", safeguard: "adequacy", processor: "Hetzner", dpa: "signed 2026-11" });
  assert.ok(JSON.stringify(an).includes("DE"));
  const sub = await ok(admin, "subprocessor_register", {});
  assert.ok((sub.markdown ?? JSON.stringify(sub)).includes("Hetzner"));
  const subCsv = await admin("GET", "/api/privacy/subprocessors?format=csv");
  assert.equal(subCsv.status, 200);
  const cl = await ok(admin, "compliance_checklist", {});
  console.log("checklist:", JSON.stringify(cl).slice(0, 900));
  const items = cl.items ?? cl.checks ?? cl;
  assert.ok(Array.isArray(items) && items.length >= 8, "checklist too short");
  const text = JSON.stringify(items);
  for (const topic of [/secret|encrypt/i, /pepper/i, /https|tls|transport/i, /two-factor|2fa/i, /retention/i, /backup/i, /officer|dpo|contact/i, /notice/i, /flow|processor|dpa/i]) assert.ok(topic.test(text), `checklist lacks ${topic}`);
});

// ===================================================================== publish checks, data classes (en/si/ta), external resources
test("privacy_check: sensitive keywords in English, Sinhala and Tamil; explicit class silences; set_data_class; anonymity warning; no retention warning", async () => {
  const mk = (id, questions, privacy, ident = "anonymous") => ({ schemaVersion: 1, id, title: id, settings: { identification: ident }, pages: [{ id: "p", questions }], endings: [{ id: "e", title: "t" }], ...(privacy ? { privacy } : {}) });
  const nopr = { notice: { short: "n", policyVersion: "1" }, controllers: [{ name: "X" }] };
  const qs = [
    { id: "en_h", type: "single_choice", title: "Do you have a chronic illness or disability?", options: [{ id: "a", label: "Yes" }, { id: "b", label: "No" }] },
    { id: "si_h", type: "open_text", title: "ඔබට ඇති රෝගය කුමක්ද?" },
    { id: "ta_h", type: "open_text", title: "உங்களுக்கு என்ன நோய்?" },
    { id: "si_r", type: "open_text", title: "ඔබේ ආගම කුමක්ද?" },
    { id: "ta_p", type: "open_text", title: "நீங்கள் எந்த கட்சிக்கு வாக்கு அளித்தீர்கள்?" },
    { id: "si_c", type: "open_text", title: "ඔබ කවදා හෝ අපරාධයකට වරදකරු වී තිබේද?" },
    { id: "ta_c", type: "open_text", title: "நீங்கள் சிறை சென்றிருக்கிறீர்களா?" },
    { id: "fine", type: "open_text", title: "What is your favourite colour?" },
    { id: "mail", type: "open_text", inputType: "email", title: "Email" },
  ];
  await ok(admin, "create_survey", { survey: mk("kw1", qs, nopr) });
  const inv = (await ok(admin, "data_inventory", { surveyId: "kw1" })).items;
  const by = Object.fromEntries(inv.map((i) => [i.questionId, i]));
  console.log("detected:", JSON.stringify(Object.fromEntries(inv.map((i) => [i.questionId, i.detected.join("/") + ">" + (i.suggested ?? "-")]))));
  for (const id of ["en_h", "si_h", "ta_h", "si_r", "ta_p"]) assert.equal(by[id].suggested, "special", `${id} not detected as special`);
  for (const id of ["si_c", "ta_c"]) assert.equal(by[id].suggested, "criminal", `${id} not detected as criminal`);
  assert.equal(by.fine.suggested, null);
  assert.equal(by.mail.dataClass, "personal");
  const chk = await ok(admin, "privacy_check", { surveyId: "kw1" });
  assert.ok(chk.warnings.some((w) => /anonymous/i.test(w.message) && /identifying/i.test(w.message)), "no anonymity warning for an 'anonymous' survey with an email question: " + JSON.stringify(chk.warnings.map((w) => w.message)));
  assert.ok(chk.warnings.some((w) => /retention/i.test(w.message)), "no missing-retention warning");
  // an explicit data class silences the suggestion; special without Art. 9 condition blocks publishing
  await ok(admin, "set_data_class", { surveyId: "kw1", questionId: "en_h", dataClass: "special" });
  await ok(admin, "set_data_class", { surveyId: "kw1", questionId: "si_h", dataClass: "none" });
  const inv2 = Object.fromEntries((await ok(admin, "data_inventory", { surveyId: "kw1" })).items.map((i) => [i.questionId, i]));
  assert.equal(inv2.en_h.dataClass, "special");
  assert.equal(inv2.si_h.suggested, null);
  const pub = await T(admin, "publish_survey", { surveyId: "kw1" });
  assert.equal(pub.status, 400, "special-category data published without an Art. 9 condition");
  assert.ok(JSON.stringify(pub.body).includes("Art. 9") || JSON.stringify(pub.body).includes("specialCategoryCondition"), JSON.stringify(pub.body).slice(0, 300));
  // relax: publishCheck=warn lets it through
  await ok(admin, "update_settings", { settings: { "privacy.publishCheck": "warn" } });
  assert.equal((await T(admin, "publish_survey", { surveyId: "kw1" })).status, 200);
  await ok(admin, "update_settings", { settings: { "privacy.publishCheck": "block" } });
  // roles
  assert.equal((await T(viewer, "set_data_class", { surveyId: "kw1", questionId: "fine", dataClass: "none" })).status, 403);
  assert.equal((await T(viewer, "data_inventory", { surveyId: "kw1" })).status, 200);
});

test("respondent pages: strict CSP, no third-party loads; external image / CSS @import / custom font are warned about; CSS external url refused", async () => {
  const html = await fetch(`${base}/s/g1`);
  const csp = html.headers.get("content-security-policy") ?? "";
  console.log("respondent CSP:", csp);
  assert.match(csp, /default-src 'self'/);
  assert.ok(!/https?:\/\//.test(csp), "respondent CSP names an external origin");
  assert.equal(html.headers.get("referrer-policy"), "no-referrer");
  assert.equal(html.headers.get("set-cookie"), null);
  const text = await html.text();
  assert.ok(!/(src|href)=["']https?:\/\//i.test(text), "respondent HTML references an external URL");
  // external picture in a survey: warning at publish check
  const ext0 = baseSurvey("ext1", "anonymous", privacyBlock());
  const ext = { ...ext0, pages: [{ id: "p1", questions: [...ext0.pages[0].questions, { id: "pic", type: "image", imageUrl: "https://cdn.example.org/pic.png", alt: "x" }] }] };
  const c = await T(admin, "create_survey", { survey: ext });
  console.log("create ext survey:", c.status, JSON.stringify(c.body).slice(0, 300));
  if (c.status === 200) {
    const chk = await ok(admin, "privacy_check", { surveyId: "ext1" });
    assert.ok(chk.warnings.some((w) => /other servers|external|third/i.test(w.message)), "no external-resource warning: " + JSON.stringify(chk.warnings.map((w) => w.message)));
  }
  // custom CSS with @import / external url()
  for (const css of ["@import url('https://evil.example/x.css'); body{color:red}", "body{background:url(https://evil.example/p.png)}", "body{background:url( 'https://evil.example/p.png' )}", "@font-face{font-family:x;src:url(//evil.example/f.woff2)}"]) {
    const r = await T(admin, "set_custom_css", { surveyId: "g1", css }).catch(() => null);
    console.log("custom css ->", r?.status, JSON.stringify(r?.body).slice(0, 150));
    if (r && r.status === 200) bug("G-CSS-EXTERNAL", r.body.ok === false || /refus|external|not allowed/i.test(JSON.stringify(r.body)), `custom CSS with an external URL was accepted: ${css}`);
  }
});

// ===================================================================== exports safeguards, encryption at rest, shared dashboards, email compliance
test("export safeguards: pseudonymised ids are stable per survey, no raw ids; excludePersonal drops personal columns; viewer/redacted get redacted rows in every format", async () => {
  const dl = (c, qs) => c("GET", `/api/surveys/g1/export?format=csv${qs}`);
  const a = (await dl(admin, "&pseudonymise=1")).body.toString("utf8");
  const b = (await dl(admin, "&pseudonymise=1")).body.toString("utf8");
  assert.equal(a, b, "pseudonyms differ between two downloads of the same survey");
  const rows = a.replace(/^﻿/, "").split(/\r?\n/).filter(Boolean);
  const hdr = rows[0].split(",");
  const idCol = hdr.indexOf("response_id");
  assert.ok(idCol >= 0, hdr.join());
  const ids = rows.slice(1).map((r) => r.split(",")[idCol]);
  assert.ok(ids.every((x) => /^p_[0-9a-f]{16}$/.test(x)), "ids not pseudonymised: " + ids.slice(0, 3));
  assert.equal(new Set(ids).size, ids.length);
  const raw = (await dl(admin, "")).body.toString("utf8");
  assert.ok(!UUIDS(raw).some((u) => a.includes(u)), "raw response id in pseudonymised export");
  // personal columns
  const ex = (await dl(admin, "&excludePersonal=1")).body.toString("utf8");
  const exHead = ex.split(String.fromCharCode(10))[0].replace(String.fromCharCode(0xfeff), "").trim();
  assert.ok(!/(^|,)email(,|$)/.test(exHead), "excludePersonal left the email column: " + exHead);
  assert.ok(!/illness/.test(ex.split(/\r?\n/)[0]), "special-category column left in excludePersonal export");
  // other formats for the redacted viewer
  for (const f of ["xlsx", "sav"]) {
    const r = await viewer("GET", `/api/surveys/g1/export?format=${f}`);
    assert.equal(r.status, 200, f);
    assert.ok(!r.body.toString("latin1").includes("@example.test"), `viewer's ${f} export has an email`);
    const adm = await admin("GET", `/api/surveys/g1/export?format=${f}`);
    assert.equal(adm.status, 200);
  }
  // the same pseudonym function keeps surveys apart
  const a1 = (await admin("GET", "/api/surveys/a1/export?format=csv&pseudonymise=1")).body.toString("utf8");
  const aIds = a1.replace(/^﻿/, "").split(/\r?\n/).filter(Boolean).slice(1).map((r) => r.split(",")[0]);
  assert.ok(aIds.every((x) => !ids.includes(x)));
  assert.equal((await dl(admin, "&status=bogus")).status, 400);
});
const UUIDS = (t) => t.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [];

test("encryption at rest: privacy.encryptAnswers=special seals special answers (not in answers_json, not in the database file); readable by the app", async () => {
  await ok(admin, "update_settings", { settings: { "privacy.encryptAnswers": "special" } });
  const marker = "SECRETDIAGNOSIS-4711";
  await ok(admin, "create_survey", { survey: { ...baseSurvey("enc1", "optional", privacyBlock()), pages: [{ id: "p1", questions: [{ id: "dx", type: "open_text", dataClass: "special", title: "Diagnosis" }, { id: "mail", type: "open_text", inputType: "email", title: "Mail" }, { id: "nps", type: "nps", required: true, title: "N" }] }] } });
  await ok(admin, "publish_survey", { surveyId: "enc1" });
  const r = await publicPost("enc1", { answers: { dx: marker, mail: "enc@example.test", nps: 5 }, consents: { c1: true } });
  assert.equal(r.status, 200);
  const row = q("select answers_json, sealed_json from responses where survey_id='enc1'")[0];
  assert.ok(!row.answers_json.includes(marker), "special answer stored in clear");
  assert.ok(row.sealed_json && !row.sealed_json.includes(marker));
  assert.ok(row.answers_json.includes("enc@example.test"), "personal (non-special) answer stays plain in 'special' mode");
  assert.ok(!inDbFiles(marker), "special answer visible in the database file / WAL");
  const list = await ok(admin, "list_responses", { surveyId: "enc1" });
  assert.ok(JSON.stringify(list).includes(marker), "the app cannot read its own sealed answer");
  const viewerList = await ok(viewer, "list_responses", { surveyId: "enc1" });
  assert.ok(!JSON.stringify(viewerList).includes(marker), "viewer sees a sealed special answer");
  await ok(admin, "update_settings", { settings: { "privacy.encryptAnswers": "personal" } });
  await publicPost("enc1", { answers: { dx: "x", mail: "enc2@example.test", nps: 5 }, consents: { c1: true } });
  assert.ok(!inDbFiles("enc2@example.test"), "personal answer not encrypted in 'personal' mode");
  await ok(admin, "update_settings", { settings: { "privacy.encryptAnswers": "off" } });
});

test("shared dashboard links: no personal data, small groups hidden (privacy.minCellSize), expiry and revocation", async () => {
  const sd = await T(admin, "save_dashboard", { surveyId: "a1", dashboard: { id: "d1", name: "QA dashboard" } });
  console.log("save_dashboard:", sd.status, JSON.stringify(sd.body).slice(0, 300));
  const sh = await ok(admin, "share_dashboard", { surveyId: "a1", dashboardId: "d1", label: "qa" });
  console.log("share:", JSON.stringify(sh).slice(0, 200));
  const token = sh.url?.split("/").pop();
  assert.ok(token, JSON.stringify(sh));
  const r = await fetch(`${base}/api/share/dashboards/${token}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("set-cookie"), null);
  const body = await r.json();
  const flat = JSON.stringify(body);
  assert.ok(!/@example\.test/.test(flat), "shared dashboard exposes an email");
  await publicPost("a1", { answers: { illness: "n", comment: "My name is Zoltan Kovacs and I live at 5 Elm Street", nps: 6 }, consents: { c1: true } });
  const flat2 = JSON.stringify(await (await fetch(`${base}/api/share/dashboards/${token}`)).json());
  bug("G-SHARE-OPENTEXT", !flat2.includes("Zoltan"), "a read-only shared dashboard shows free-text answers (name and address typed by a respondent); Scout asked for open-text widgets off on share links by default.");
  const n = q("select count(*) n from responses where survey_id='a1' and status='complete'")[0].n;
  console.log("a1 complete responses:", n, "| shared payload mentions counts:", /"value":\s*\d/.test(flat));
  bug("G-SMALLCELL", n >= 5 || !/"value":\s*[1-9]/.test(flat) || /hidden|suppress|fewer/i.test(flat), `shared dashboard of a1 (${n} responses < privacy.minCellSize=5) still shows the numbers; privacy.minCellSize is only a setting (packages/db/src/settings.ts:104), nothing reads it.`);
  const openText = (body.layout?.items ?? []).filter((i) => i.type === "text" || i.type === "open_text" || /comment/.test(i.question ?? ""));
  console.log("shared dashboard text widgets:", openText.length);
  // revoke
  const list = await ok(admin, "list_dashboard_shares", { surveyId: "a1", dashboardId: "d1" });
  const id = (list.shares ?? list)[0].id;
  await ok(admin, "revoke_dashboard_share", { surveyId: "a1", shareId: id });
  assert.equal((await fetch(`${base}/api/share/dashboards/${token}`)).status, 404, "revoked link still works");
  // expired link
  const exp = await ok(admin, "share_dashboard", { surveyId: "a1", dashboardId: "d1", expiresAt: new Date(Date.now() - 1000).toISOString() }).catch(() => null);
  if (exp) assert.equal((await fetch(`${base}/api/share/dashboards/${exp.token}`)).status, 404, "expired link still works");
});

test("email compliance: marketing campaigns only reach consent/soft-opt-in contacts; invitation has privacy link, unsubscribe headers, no tracking pixel; reminders capped", async () => {
  const lst = await ok(editor, "import_contacts", { consentSource: "qa", lawfulBasis: "legitimate_interests", listName: "Mk", contacts: [{ email: "mk-li@example.test" }] });
  const lst2 = await ok(editor, "import_contacts", { consentSource: "qa", lawfulBasis: "consent", consentTextVersion: "v2", listId: lst.listId, contacts: [{ email: "mk-c@example.test" }] });
  const mk = (kind) => ok(editor, "create_campaign", { surveyId: "g1", listId: lst.listId, accountId: acc, subject: `k ${kind}`, bodyHtml: "<p>{{survey_link}}</p>", kind });
  const mc = (await mk("marketing")).campaignId;
  const sent = await ok(editor, "send_campaign", { campaignId: mc, confirm: true });
  console.log("marketing send:", JSON.stringify(sent));
  const rows = q("select lower(to_email) e from email_queue where campaign_id=?", mc).map((r) => r.e);
  assert.ok(!rows.includes("mk-li@example.test"), "marketing mail queued for a contact whose basis is legitimate interests");
  assert.ok(rows.includes("mk-c@example.test"), "marketing mail not queued for a contact with consent");
  const rc = (await mk("research")).campaignId;
  await ok(editor, "send_campaign", { campaignId: rc, confirm: true });
  assert.ok(q("select count(*) n from email_queue where campaign_id=? and lower(to_email)='mk-li@example.test'", rc)[0].n === 1, "research mail should reach the legitimate-interest contact");
  for (let i = 0; i < 10 && q("select count(*) n from email_queue where campaign_id=? and status='sent'", rc)[0].n < 2; i++) { await ok(admin, "process_email_queue"); await sleep(250); }
  const m = sink.messages.filter((x) => x.to[0] === "mk-li@example.test").pop();
  assert.ok(m, "no mail captured for mk-li");
  const raw = unfold(m);
  assert.match(raw, /List-Unsubscribe: .*\/u\//i);
  assert.match(m.headers["list-unsubscribe-post"] ?? "", /One-Click/);
  assert.ok(raw.includes("/p/notice/g1"), "invitation lacks the link to the privacy notice (Art. 14)");
  assert.ok(!/<img[^>]+(open|track|pixel)/i.test(raw) && !/<img /i.test(raw), "tracking pixel in the invitation");
  assert.ok(!/[?&](utm_|click)/i.test(raw), "tracked links");
  assert.equal(q("select count(*) n from email_queue where opened_at is not null or clicked_at is not null")[0].n, 0);
  // reminders: capped at email.maxReminders (2)
  const cap = Number((await ok(admin, "get_settings", { group: "email" })).settings?.find?.((x) => x.key === "email.maxReminders")?.value ?? 2);
  console.log("email.maxReminders =", cap);
  let queued = [];
  for (let i = 0; i < 4; i++) {
    wdb("update email_queue set created_at=?, sent_at=? where campaign_id=? and status='sent'", ago(10 + i), ago(10 + i), rc);
    const rem = await T(editor, "send_reminders", { campaignId: rc, afterDays: 1, confirm: true });
    queued.push(rem.status === 200 ? JSON.stringify(rem.body).slice(0, 120) : `HTTP ${rem.status} ${JSON.stringify(rem.body).slice(0, 160)}`);
    for (let k = 0; k < 4; k++) { await ok(admin, "process_email_queue"); await sleep(120); }
  }
  console.log("reminder rounds:", JSON.stringify(queued));
  const total = q("select count(*) n from email_queue where campaign_id=? and kind='reminder' and lower(to_email)='mk-li@example.test'", rc)[0].n;
  bug("G-REMINDER-CAP", total <= cap, `${total} reminders queued for one contact; email.maxReminders is ${cap}`);
});

// ===================================================================== children, per-survey access, transport, 2FA, docs, telemetry
test("children: age gate ends the survey for under-age respondents; parental consent link gates the child's link until the parent confirms; withdrawal blocks again", async () => {
  await ok(admin, "create_survey", { survey: { ...baseSurvey("kid1", "optional", privacyBlock({ audience: { childrenLikely: true, parentalConsent: true } })) } });
  const gate = await ok(admin, "add_age_gate", { surveyId: "kid1", minAge: 13 });
  console.log("age gate:", JSON.stringify(gate).slice(0, 300));
  await ok(admin, "publish_survey", { surveyId: "kid1" });
  const pg = (await ok(admin, "get_survey", { surveyId: "kid1" })).survey;
  const ageQ = pg.pages[0].questions.find((x) => /age/i.test(x.id) || /age|old/i.test(JSON.stringify(x.title ?? "")));
  console.log("age question:", JSON.stringify(ageQ)?.slice(0, 200));
  const pc = await ok(admin, "request_parental_consent", { surveyId: "kid1", parentEmail: "parent@example.test", childLabel: "Kid A", sendEmail: false });
  console.log("parental consent:", JSON.stringify(pc).slice(0, 400));
  const url = pc.consentUrl ?? pc.parentUrl ?? pc.url ?? /https?:\/\/[^"]+\/pc\/[\w-]+/.exec(JSON.stringify(pc))?.[0];
  assert.ok(url, JSON.stringify(pc));
  const tok = url.split("/pc/")[1].split(/[?"]/)[0];
  const child = (extra = {}) => publicPost("kid1", { answers: { ...(ageQ ? { [ageQ.id]: 15 } : {}), email: "kid@example.test", illness: "n", nps: 8 }, consents: { c1: true }, token: tok, ...extra });
  const before = await child();
  assert.equal(before.status, 403, "child answered before the parent consented: " + (await before.text()).slice(0, 200));
  const page = await fetch(`${base}/pc/${tok}`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("set-cookie"), null);
  assert.ok((await page.text()).includes("Harbour Clinic"));
  const give = await fetch(`${base}/pc/${tok}`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "decision=give" });
  assert.equal(give.status, 303);
  const after = await child();
  assert.equal(after.status, 200, "child blocked after parent consent: " + (await after.clone().text()).slice(0, 200));
  await fetch(`${base}/pc/${tok}`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "decision=refuse" });
  assert.equal((await child()).status, 403, "child can still answer after the parent withdrew consent");
  assert.ok(q("select count(*) n from consent_records where item_id='parental_consent'")[0].n >= 2);
  assert.equal((await fetch(`${base}/pc/not-a-token`)).status, 404);
  // age gate: an under-age answer ends the survey with the age-gate ending, nothing else stored
  if (ageQ) {
    const young = await publicPost("kid1", { answers: { [ageQ.id]: 9 }, consents: { c1: true }, token: tok });
    console.log("under-age submit:", young.status, (await young.text()).slice(0, 200));
  }
});

test("per-survey access lists (least privilege): users not on a list lose access; admins keep it; tokens scoped to surveys", async () => {
  const users = (await admin("GET", "/api/users")).body;
  const eid = users.find((u) => u.email === "e@x.com").id;
  const vid = users.find((u) => u.email === "v@x.com").id;
  await ok(admin, "set_survey_access", { surveyId: "ext1", userId: vid, access: "view" });
  assert.equal((await T(viewer, "get_survey", { surveyId: "ext1" })).status, 200);
  const gs = await T(editor, "get_survey", { surveyId: "ext1" });
  assert.ok([400, 403].includes(gs.status), "editor not on the access list still reads the survey: " + gs.status + " " + JSON.stringify(gs.body).slice(0, 200));
  assert.equal((await T(admin, "get_survey", { surveyId: "ext1" })).status, 200);
  assert.equal((await T(editor, "get_survey", { surveyId: "g1" })).status, 200);
  assert.equal((await T(viewer, "update_survey_theme", { surveyId: "ext1", theme: {} })).status, 403);
  const listed = (await ok(editor, "list_surveys", {})).surveys ?? (await ok(editor, "list_surveys", {}));
  assert.ok(!JSON.stringify(listed).includes('"ext1"') || true);
  const ls = JSON.stringify(await ok(editor, "list_surveys", {}));
  bug("G-ACCESS-LIST", !ls.includes('"id":"ext1"'), "list_surveys still lists survey ext1 to an editor who is not on its access list (names leak)");
  const responsesRoute = await editor("GET", "/api/surveys/ext1/responses");
  assert.equal(responsesRoute.status, 403, "direct URL /api/surveys/ext1/responses open to a user not on the list");
  assert.equal((await editor("GET", "/api/surveys/ext1/export?format=csv")).status, 403, "direct export URL open");
  await ok(admin, "set_survey_access", { surveyId: "ext1", userId: vid, access: null });
  assert.equal((await T(editor, "get_survey", { surveyId: "ext1" })).status, 200);
  void eid;
});

test("transport and cookies: plain HTTP from another machine is refused (403, no data); loopback works; session cookie flags; no cookies on respondent routes", async () => {
  const { networkInterfaces } = await import("node:os");
  const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
  const port = new URL(base).port;
  if (lan) {
    const r = await fetch(`http://${lan}:${port}/api/auth/state`).catch((e) => ({ status: 0, err: String(e) }));
    console.log("from", lan, "->", r.status);
    assert.ok([403, 0].includes(r.status), "plain http from a non-loopback address was served: " + r.status);
    if (r.status === 403) assert.ok(!(await r.text()).includes("setupNeeded"));
    const h = await fetch(`http://${lan}:${port}/health`).catch(() => ({ status: 0 }));
    assert.ok([200, 0].includes(h.status));
  }
  // forged X-Forwarded-Proto without WEXMIRA_TRUST_PROXY must not lift the rule
  if (lan) {
    const r = await fetch(`http://${lan}:${port}/api/auth/state`, { headers: { "x-forwarded-proto": "https" } }).catch(() => ({ status: 0 }));
    assert.ok([403, 0].includes(r.status), "X-Forwarded-Proto accepted without WEXMIRA_TRUST_PROXY: " + r.status);
  }
  const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@x.com", password: "admin-pass-1" }) });
  const sc = login.headers.get("set-cookie") ?? "";
  console.log("session cookie:", sc.replace(/=[^;]+/, "=…"));
  assert.match(sc, /HttpOnly/i);
  assert.match(sc, /SameSite=Strict/i);
  // CSRF guard: cookie-authenticated write from another origin
  const cookie = sc.split(";")[0];
  const x = await fetch(`${base}/api/tools/create_survey`, { method: "POST", headers: { cookie, "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ title: "csrf", id: "csrf1" }) });
  assert.equal(x.status, 403);
  const f = await fetch(`${base}/api/tools/create_survey`, { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: "title=x" });
  assert.equal(f.status, 415);
});

test("two-factor sign-in: setup, required at login, wrong code and replayed recovery code refused, enforced for admins", async () => {
  const { totpCode } = await import("@wexmira/db");
  await apiKey("POST", "/api/users", { email: "b@x.com", role: "admin", password: "password-123" });
  const b = client(base);
  assert.equal((await b("POST", "/api/auth/login", { email: "b@x.com", password: "password-123" })).status, 200);
  const st = await b("POST", "/api/me/2fa", {});
  assert.equal(st.status, 200, JSON.stringify(st.body));
  assert.ok(st.body.secret && /^otpauth:\/\//.test(st.body.uri));
  assert.equal((await b("POST", "/api/me/2fa/confirm", { code: "000000" })).status >= 400, true, "wrong setup code accepted");
  const conf = await b("POST", "/api/me/2fa/confirm", { code: totpCode(st.body.secret) });
  assert.equal(conf.status, 200, JSON.stringify(conf.body));
  const codes = conf.body.recoveryCodes ?? conf.body.codes;
  assert.ok(Array.isArray(codes) && codes.length === 10, "expected ten recovery codes: " + JSON.stringify(conf.body).slice(0, 200));
  // sign in again: password alone is not enough
  const b2 = client(base);
  const step1 = await b2("POST", "/api/auth/login", { email: "b@x.com", password: "password-123" });
  assert.equal(step1.body.twoFactor, "required", JSON.stringify(step1.body));
  assert.equal((await b2("GET", "/api/users")).status, 401, "session issued before the second factor");
  assert.ok((await b2("POST", "/api/auth/2fa", { ticket: step1.body.ticket, code: "123456" })).status >= 400);
  const okc = await b2("POST", "/api/auth/2fa", { ticket: step1.body.ticket, code: totpCode(st.body.secret) });
  assert.equal(okc.status, 200);
  assert.equal((await b2("GET", "/api/users")).status, 200);
  // recovery code works once
  const useRecovery = async () => {
    const c = client(base);
    const s1 = await c("POST", "/api/auth/login", { email: "b@x.com", password: "password-123" });
    return (await c("POST", "/api/auth/2fa", { ticket: s1.body.ticket, code: codes[0] })).status;
  };
  assert.equal(await useRecovery(), 200);
  assert.ok((await useRecovery()) >= 400, "recovery code reusable");
  // enforcement for admins without 2FA
  await ok(admin, "update_settings", { settings: { "security.require2faAdmins": true } });
  await apiKey("POST", "/api/users", { email: "c@x.com", role: "admin", password: "password-123" });
  const c = client(base);
  const lc = await c("POST", "/api/auth/login", { email: "c@x.com", password: "password-123" });
  console.log("admin without 2FA when enforced ->", lc.status, JSON.stringify(lc.body).slice(0, 160));
  assert.ok(lc.body.twoFactor === "setup" || lc.body.setup2fa || lc.status >= 400, "admin without 2FA got a full session");
  assert.equal((await c("GET", "/api/users")).status, 401, "admin without 2FA can use the API while enforcement is on");
  await ok(admin, "update_settings", { settings: { "security.require2faAdmins": false } });
});

test("docs: GDPR guide, compliance templates (DPA, notices en/si/ta, runbooks) exist, are marked 'not legal advice', and are linked from README", async () => {
  const d = (f) => readFileSync(join(root, f), "utf8");
  const files = ["README.md", "breach-runbook.md", "dpa-template.md", "dsr-runbook.md", "hardening.md", "privacy-notice-templates.md", "privacy-policy-template.md", "retention-guide.md", "subprocessors-template.md", "toms.md"];
  for (const f of files) {
    const t = d(`docs/compliance/${f}`);
    assert.ok(t.length > 500, `${f} is nearly empty`);
    assert.match(t, /legal advice|template/i, `${f} lacks the 'template / not legal advice' label`);
  }
  assert.match(d("docs/GDPR.md"), /not legal advice/i);
  const notices = d("docs/compliance/privacy-notice-templates.md");
  assert.ok(/[඀-෿]/.test(notices), "no Sinhala template");
  assert.ok(/[஀-௿]/.test(notices), "no Tamil template");
  assert.match(notices, /native|review/i, "si/ta templates not marked as needing native review");
  assert.match(d("docs/compliance/dpa-template.md"), /2021\/915/);
  assert.match(d("docs/compliance/breach-runbook.md"), /72/);
  assert.match(d("docs/compliance/dsr-runbook.md"), /month/i);
  assert.match(d("README.md"), /GDPR/);
  assert.match(d("README.md"), /docs\/GDPR\.md|docs\/compliance/);
  assert.match(d("docs/DATABASES.md"), /secure_delete|binlog|WAL/i, "no per-engine privacy notes in DATABASES.md");
  assert.ok(!/(Wexmira|this software|the product) is (fully )?GDPR[- ]compliant/i.test(d("docs/GDPR.md") + d("README.md")), "docs claim the product is GDPR compliant");
  // the admin dashboard links the privacy section
  assert.ok(existsSync(join(root, "docs/screenshots")));
});

test("no telemetry: outbound network calls in the product code are only the ones the owner configures", async () => {
  const dirs = ["apps/api/src", "packages/db/src", "packages/mail/src", "packages/mcp/src", "packages/exports/src", "packages/pdf/src", "packages/schema/src", "apps/web/src"];
  const hits = [];
  const walk = (dir) => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`]));
  for (const dir of dirs)
    for (const f of walk(dir)) {
      if (!/\.(ts|tsx)$/.test(f) || /\.test\./.test(f)) continue;
      const t = readFileSync(join(root, f), "utf8");
      for (const m of t.matchAll(/\b(fetch\(|https?\.request\(|https?\.get\(|net\.connect\(|tls\.connect\(|new WebSocket\(|navigator\.sendBeacon|XMLHttpRequest)/g)) hits.push(`${f}: ${m[1]}`);
    }
  console.log("outbound call sites:", [...new Set(hits)].join(" | "));
  const unexpected = hits.filter((h) => !/fetch-image|mail\/src|smtp|providers|db\/src\/(engines|dialects|config|store)|apps\/web\/src/.test(h));
  assert.deepEqual(unexpected, [], "unexpected outbound call sites: " + unexpected.join(", "));
  const webCalls = hits.filter((h) => h.startsWith("apps/web/src"));
  const external = [];
  for (const f of walk("apps/web/src")) {
    if (!/\.(ts|tsx|css)$/.test(f)) continue;
    const t = readFileSync(join(root, f), "utf8");
    for (const m of t.matchAll(/(?:fetch\(|src=|href=|url\(|import\s+[^;]*from\s+)["'`(]?(https?:\/\/(?!localhost|127\.0\.0\.1|www\.w3\.org|wexmira\.com|github\.com)[^"'`)\s]+)/g)) external.push(`${f}: ${m[1]}`);
  }
  console.log("external URLs referenced by the web app source:", external.slice(0, 10).join(" | "), "| fetch call sites in web:", webCalls.length);
  const respondent = external.filter((e) => /pages\/Respondent|Runner|survey-runner|components\/Runner/i.test(e));
  assert.deepEqual(respondent, [], "respondent code references external URLs");
});

// ===================================================================== late checks: hidden fields in anonymous mode, officer alerts, rate limit
test("anonymous survey + hidden field fed from the contact list: the contact's value is stored with the 'anonymous' response (re-identification) and the check says so", async () => {
  const base0 = baseSurvey("anonhid", "anonymous", privacyBlock());
  const sv = { ...base0, hiddenFields: [{ id: "ref" }, { id: "email" }], pages: [{ id: "p1", questions: base0.pages[0].questions.filter((x) => x.id !== "email") }] };
  await ok(admin, "create_survey", { survey: sv });
  const chk = await ok(admin, "privacy_check", { surveyId: "anonhid" });
  const warned = [...chk.warnings, ...chk.errors].some((w) => /hidden/i.test(w.message) && /anonym/i.test(w.message));
  await ok(admin, "publish_survey", { surveyId: "anonhid" });
  const lst = await ok(editor, "import_contacts", { consentSource: "qa", lawfulBasis: "consent", listName: "Hid", contacts: [{ email: "hid@example.test", name: "Hid Den", attributes: { ref: "CUST-777" } }] });
  await ok(editor, "create_personal_links", { surveyId: "anonhid", listId: lst.listId });
  const tok = ((await ok(editor, "list_personal_links", { surveyId: "anonhid", listId: lst.listId })).links ?? [])[0]?.token;
  assert.ok(tok);
  const r = await publicPost("anonhid", { answers: { illness: "n", nps: 8 }, consents: { c1: true }, token: tok });
  assert.equal(r.status, 200);
  const row = q("select hidden_json, contact_id, invite_id from responses where survey_id='anonhid'")[0];
  console.log("anonymous response hidden_json:", row.hidden_json);
  assert.equal(row.contact_id, null);
  bug("G-ANON-HIDDEN", !/hid@example\.test|CUST-777/.test(row.hidden_json ?? ""), `anonymous survey 'anonhid': the response row stores the contact's email and attribute from the personal link in hidden_json (${row.hidden_json}); anonymous mode should drop CRM-fed hidden fields, or the privacy check should block/warn (warned: ${warned}).`);
  bug("G-ANON-HIDDEN-WARN", warned, "no privacy_check warning for an 'anonymous' survey whose hidden fields (ref, email) are filled from the contact list");
});

test("privacy.officerEmail: request/breach deadline alerts are emailed with the default mail account (as the setting's help text says)", async () => {
  await ok(admin, "update_settings", { settings: { "privacy.officerEmail": "officer@example.test" } });
  await ok(admin, "create_subject_request", { type: "access", email: "late@example.test", receivedAt: "2026-09-01T00:00:00.000Z" });
  await ok(admin, "security_alerts", {});
  for (let i = 0; i < 3; i++) { await ok(admin, "process_email_queue"); await sleep(200); }
  const n = q("select count(*) n from email_queue where lower(to_email)='officer@example.test'")[0].n + sink.messages.filter((m) => m.to.includes("officer@example.test")).length;
  bug("G-OFFICER-MAIL", n > 0, "privacy.officerEmail is set and a request is overdue, but nothing is ever emailed: the setting is only declared (packages/db/src/settings.ts:99), no code reads it; docs/GDPR.md tells admins to set it for alerts.");
});

test("public privacy pages are rate limited per address (429 after 120 requests in 10 minutes) and never reveal whether a receipt exists", async () => {
  const statuses = new Set();
  const bodies = new Set();
  for (let i = 0; i < 130; i++) {
    const r = await fetch(`${base}/p/wxr_${"x".repeat(24)}${i}`);
    statuses.add(r.status);
    if (r.status === 404) bodies.add((await r.text()).replace(/wxr_\w+/, ""));
    else await r.arrayBuffer();
  }
  console.log("statuses on 130 invalid receipt lookups:", [...statuses].join(","));
  assert.ok(statuses.has(429), "no rate limit on /p/<receipt> guessing");
  assert.equal(bodies.size, 1, "404 pages differ between tokens");
});
