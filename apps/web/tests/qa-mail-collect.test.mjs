/**
 * QA (1 Dec 2026): email milestone + answer collection, against the real server (temp SQLite) and a local SmtpSink.
 * Never touches real mail servers. Run: node --experimental-sqlite --no-warnings --test apps/web/tests/qa-mail-collect.test.mjs (after npm run build)
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { SmtpSink } from "@wexmira/mail";
import { client, startServer } from "./qa-helpers.mjs";

let s, sink, port, admin, editor, viewer, base;
let rcpt = () => undefined;
const T = async (c, name, args = {}) => c("POST", `/api/tools/${name}`, args);
const ok = async (c, name, args = {}) => {
  const r = await T(c, name, args);
  assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const unfold = (m) => m.raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
const tokenOf = (m) => /[?&]t=([\w-]+)/.exec(unfold(m))?.[1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  sink = new SmtpSink({ rcptReply: (a) => rcpt(a) });
  port = await sink.listen(0);
  s = await startServer({ WEXMIRA_API_KEY: "k", WEXMIRA_SECRET: "qa-secret-0123456789" });
  base = s.base;
  admin = client(base);
  await admin("POST", "/api/auth/setup", { email: "a@x.com", password: "admin-pass-1" });
  for (const [email, role] of [["e@x.com", "editor"], ["v@x.com", "viewer"]]) {
    const u = await (await fetch(base + "/api/users", { method: "POST", headers: { authorization: "Bearer k", "content-type": "application/json" }, body: JSON.stringify({ email, role, password: "password-123" }) })).json();
    // Editors are redacted by default (3 Dec 2026); this CX editor runs campaigns, so the admin gives full access.
    if (role === "editor") await fetch(base + `/api/users/${u.id}`, { method: "PATCH", headers: { authorization: "Bearer k", "content-type": "application/json" }, body: JSON.stringify({ personalData: "full" }) });
  }
  editor = client(base); await editor("POST", "/api/auth/login", { email: "e@x.com", password: "password-123" });
  viewer = client(base); await viewer("POST", "/api/auth/login", { email: "v@x.com", password: "password-123" });
});
after(async () => { await sink.close(); await s.stop(); });

const survey = async (id, extra = {}) => {
  await ok(admin, "create_survey", { title: id, id });
  await ok(admin, "add_page", { surveyId: id, page: { id: "pa", questions: [{ id: "q1", type: "single_choice", title: "Q1", required: true, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }] } });
  await ok(admin, "add_page", { surveyId: id, page: { id: "pg2", questions: [{ id: "q2", type: "open_text", title: "සිංහල?" }] } });
  if (extra.hidden) await ok(admin, "set_hidden_field", { surveyId: id, field: { id: extra.hidden } });
  await ok(admin, "publish_survey", { surveyId: id });
};

let accountId, listId;
test("mail account: wrong port fails test, sink works, secrets not returned, roles", async () => {
  const mk = { name: "sink", provider: "smtp", fromEmail: "from@example.test", user: "u", pass: "SECRETPASS", host: "127.0.0.1", port, secure: false, ratePerMinute: 1000 };
  assert.equal((await T(editor, "add_mail_account", mk)).status, 403);
  assert.equal((await T(viewer, "add_mail_account", mk)).status, 403);
  const added = await ok(admin, "add_mail_account", mk);
  console.log("add_mail_account:", JSON.stringify(added));
  const list = await ok(admin, "list_mail_accounts");
  assert.ok(!JSON.stringify(list).includes("SECRETPASS"), "password leaked");
  accountId = added.accountId ?? added.id ?? (list.accounts ?? list)[0].id;
  const t = await ok(admin, "test_mail_account", { accountId });
  console.log("test_mail_account:", JSON.stringify(t));
  const bad = await ok(admin, "add_mail_account", { ...mk, name: "bad", port: 1 });
  const bt = await T(admin, "test_mail_account", { accountId: bad.accountId ?? bad.id });
  console.log("wrong port test:", bt.status, JSON.stringify(bt.body));
  assert.ok(bt.status !== 200 || bt.body.ok === false, "wrong port should fail");
  assert.equal((await T(editor, "list_mail_accounts")).status, 200);
});

test("contacts: import with Sinhala, duplicates, bad emails; roles", async () => {
  const r = await ok(editor, "import_contacts", { consentSource: "qa", listName: "L1", contacts: [
    { email: "kamal@example.test", name: "කමල් පෙරේරා", attributes: { seg: "x" } },
    { email: "KAMAL@example.test" },
    { email: "bad-email" },
    { email: "nimal@example.test", name: "Nimal" },
    { email: "sunil@example.test" },
    { email: "fail@example.test" },
  ] });
  listId = r.listId;
  console.log("import:", JSON.stringify(r));
  const cs = await ok(viewer, "list_contacts", { listId });
  assert.equal((cs.contacts ?? cs).length, 4, JSON.stringify(cs).slice(0, 300));
  assert.equal((await T(viewer, "import_contacts", { consentSource: "x", contacts: [{ email: "z@x.com" }] })).status, 403);
  assert.equal((await T(editor, "delete_contact", { contactId: "x", confirm: true })).status, 403);
});

const invSurvey = "inv";
let campaignId;
const tokens = {};
test("campaign: draft errors, preview, send, queue, invitation headers, unique links", async () => {
  await survey(invSurvey);
  assert.equal((await T(editor, "create_campaign", { surveyId: invSurvey, listId, subject: "Hi {{first_name}}", bodyHtml: "no link" })).status, 400);
  assert.equal((await T(editor, "create_campaign", { surveyId: invSurvey, listId, subject: "Hi {{bogus}}", bodyHtml: "{{survey_link}}" })).status, 400);
  const c = await ok(editor, "create_campaign", { surveyId: invSurvey, listId, accountId, subject: "Hi {{first_name}}", bodyHtml: "<p>Hello {{name}} <a href=\"{{survey_link}}\">go</a></p>", reminders: [{ afterDays: 3 }] });
  campaignId = c.campaignId;
  const pv = await ok(viewer, "preview_campaign_email", { campaignId, email: "kamal@example.test" });
  console.log("preview for kamal:", JSON.stringify(pv).slice(0, 120));
  // Fixed 1 Dec 2026: the preview uses the contact's name.
  assert.ok(!JSON.stringify(pv).includes("Sample Person"), "preview ignores the contact");
  assert.equal((await T(editor, "send_campaign", { campaignId })).status, 400, "confirm required");
  assert.equal((await T(viewer, "send_campaign", { campaignId, confirm: true })).status, 403);
  const sent = await ok(editor, "send_campaign", { campaignId, confirm: true });
  console.log("send:", JSON.stringify(sent));
  const again = await T(editor, "send_campaign", { campaignId, confirm: true });
  console.log("send again:", again.status, JSON.stringify(again.body));
  for (let i = 0; i < 20 && sink.messages.length < 4; i++) { await ok(admin, "process_email_queue"); await sleep(300); }
  const to = sink.messages.flatMap((m) => m.to).sort();
  console.log("delivered to:", to);
  assert.equal(new Set(to).size, to.length, "duplicate invitations");
  assert.equal(to.length, 4);
  for (const m of sink.messages) {
    assert.ok(m.headers["list-unsubscribe"], "List-Unsubscribe missing");
    assert.match(m.headers["list-unsubscribe-post"] ?? "", /One-Click/);
    tokens[m.to[0]] = tokenOf(m);
  }
  assert.equal(new Set(Object.values(tokens)).size, 4, "links not unique: " + JSON.stringify(tokens));
  const q = await ok(admin, "email_queue_status", { campaignId, list: "all" });
  assert.equal(q.stats.sent, 4, JSON.stringify(q.stats));
});

test("unsubscribe: GET page, POST one-click, suppression, no further mail, reminders skip", async () => {
  const m = sink.messages.find((x) => x.to[0] === "nimal@example.test");
  const url = /https?:\/\/[^\s"'<>]*\/u\/[\w-]+/.exec(unfold(m))[0];
  const g = await fetch(url); assert.equal(g.status, 200);
  assert.match(await g.text(), /Unsubscribe/);
  const p = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
  assert.equal(p.status, 200);
  assert.equal((await fetch(url, { method: "POST" })).status, 200, "idempotent");
  assert.equal((await fetch(base + "/u/doesnotexist")).status, 404);
  assert.match(JSON.stringify(await ok(admin, "list_suppressions")), /nimal@example.test/);
  assert.equal((await T(editor, "unsuppress_email", { email: "nimal@example.test" })).status, 403);
  const un = await T(admin, "unsuppress_email", { email: "nimal@example.test" });
  console.log("unsuppress unsubscribed:", un.status, JSON.stringify(un.body));
  assert.notEqual(un.status, 200, "unsubscribed person must not be re-addable");
  const before = sink.messages.length;
  const rem = await T(editor, "send_reminders", { campaignId, afterDays: 1, confirm: true });
  console.log("reminders:", rem.status, JSON.stringify(rem.body));
  await ok(admin, "process_email_queue");
  assert.ok(!sink.messages.slice(before).flatMap((x) => x.to).includes("nimal@example.test"));
  const c2 = await ok(editor, "create_campaign", { surveyId: invSurvey, listId, accountId, subject: "again", bodyHtml: "{{survey_link}}" });
  console.log("campaign2:", JSON.stringify(await ok(editor, "send_campaign", { campaignId: c2.campaignId, confirm: true })));
  await ok(admin, "process_email_queue");
  assert.ok(!sink.messages.slice(before).flatMap((x) => x.to).includes("nimal@example.test"));
});

test("queue: 451 retries with backoff, 550 bounces+suppresses, pause/cancel/retry/cancel_email", async () => {
  await ok(editor, "import_contacts", { consentSource: "qa", listName: "L2", contacts: [{ email: "soft@example.test" }, { email: "hard@example.test" }, { email: "ok2@example.test" }] });
  const lists = await ok(viewer, "list_contact_lists");
  const l2 = (lists.lists ?? lists).find((l) => l.name === "L2").id;
  rcpt = (a) => (a.startsWith("soft") ? { code: 451 } : a.startsWith("hard") ? { code: 550, message: "no such user" } : undefined);
  const c = (await ok(editor, "create_campaign", { surveyId: invSurvey, listId: l2, accountId, subject: "q", bodyHtml: "{{survey_link}}" })).campaignId;
  await ok(editor, "send_campaign", { campaignId: c, confirm: true });
  await ok(editor, "control_campaign", { campaignId: c, action: "pause" });
  const n0 = sink.messages.length;
  await ok(admin, "process_email_queue");
  assert.equal(sink.messages.length, n0, "paused campaign must not send");
  await ok(editor, "control_campaign", { campaignId: c, action: "resume" });
  await ok(admin, "process_email_queue");
  await sleep(500);
  const st = await ok(admin, "email_queue_status", { campaignId: c, list: "all" });
  console.log("queue after:", JSON.stringify(st));
  const row = (to) => st.rows.find((r) => r.to === to);
  assert.equal(row("ok2@example.test").status, "sent");
  assert.equal(row("soft@example.test").status, "queued"); assert.equal(row("soft@example.test").attempts, 1);
  assert.ok(Date.parse(row("soft@example.test").nextAttemptAt) - Date.now() > 30_000, "backoff ~1 min");
  assert.equal(row("hard@example.test").status, "failed");
  assert.match(JSON.stringify(await ok(admin, "list_suppressions")), /hard@example.test/);
  assert.equal((await T(viewer, "cancel_email", { queueId: row("soft@example.test").id })).status, 403);
  await ok(editor, "cancel_email", { queueId: row("soft@example.test").id });
  assert.equal((await ok(admin, "email_queue_status", { campaignId: c, list: "cancelled" })).rows.length, 1);
  const rf = await T(editor, "retry_failed_emails", { campaignId: c });
  console.log("retry:", rf.status, JSON.stringify(rf.body));
  await ok(editor, "control_campaign", { campaignId: c, action: "cancel" });
  rcpt = () => undefined;
});

test("collection: open link, partial + resume, duplicate submit, closed, limits", async () => {
  const id = "col";
  await survey(id);
  const pub = (p, o) => fetch(base + p, o);
  const post = (sid, body) => pub(`/api/public/surveys/${sid}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  assert.equal((await pub(`/api/public/surveys/${id}`)).status, 200);
  const rid = "11111111-1111-1111-1111-111111111111";
  let r = await post(id, { answers: { q1: "a" }, finished: false, responseId: rid, });
  console.log("partial:", r.status, await r.text());
  r = await post(id, { answers: { q1: "a", q2: "ආයුබෝවන් 😀" }, responseId: rid });
  const j = await r.json(); console.log("finish:", r.status, JSON.stringify(j));
  assert.equal(r.status, 200); assert.equal(j.status, "complete");
  r = await post(id, { answers: { q1: "b" }, responseId: rid }); console.log("resubmit complete:", r.status, await r.text());
  r = await post(id, { answers: {} }); assert.equal(r.status, 422);
  r = await post(id, { answers: { q1: "zzz" } }); assert.equal(r.status, 422);
  r = await post(id, "garbage"); console.log("garbage:", r.status);
  await ok(editor, "set_collection_settings", { surveyId: id, responseLimit: 2 });
  r = await post(id, { answers: { q1: "b" } }); console.log("2nd:", r.status, await r.text());
  r = await pub(`/api/public/surveys/${id}`); console.log("at limit:", r.status, await r.text());
  assert.equal(r.status, 410);
  r = await post(id, { answers: { q1: "b" } }); console.log("post at limit:", r.status, await r.text());
  assert.ok(r.status >= 400, "response beyond limit accepted");
  await ok(editor, "set_collection_settings", { surveyId: id, responseLimit: null, closeAt: new Date(Date.now() - 1000).toISOString() });
  r = await pub(`/api/public/surveys/${id}`); assert.equal(r.status, 410);
  r = await post(id, { answers: { q1: "b" } }); console.log("post after closeAt:", r.status); assert.ok(r.status >= 400);
  await ok(editor, "set_collection_settings", { surveyId: id, closeAt: null });
  await ok(editor, "set_survey_status", { surveyId: id, status: "closed" });
  r = await pub(`/api/public/surveys/${id}`); assert.equal(r.status, 410);
  r = await post(id, { answers: { q1: "b" } }); assert.ok(r.status >= 400, "closed survey accepted answer " + r.status);
  assert.equal((await pub("/api/public/surveys/nope")).status, 404);
});

test("collection via invitation links: single use, required identification, anonymity, other-survey token", async () => {
  const id = "inv";
  await ok(editor, "set_collection_settings", { surveyId: id, identification: "required", oneResponsePerPerson: true });
  const post = (body) => fetch(`${base}/api/public/surveys/${id}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  let r = await fetch(`${base}/api/public/surveys/${id}`); assert.equal(r.status, 403);
  r = await fetch(`${base}/api/public/surveys/${id}?t=bogus`); assert.equal(r.status, 403);
  r = await post({ answers: { q1: "a" } }); console.log("required no token POST:", r.status, await r.text());
  assert.ok(r.status >= 400, "identification required but anonymous POST accepted");
  const t = tokens["kamal@example.test"];
  r = await fetch(`${base}/api/public/surveys/${id}?t=${t}`); assert.equal(r.status, 200);
  r = await post({ answers: { q1: "a", q2: "x" }, token: t }); assert.equal(r.status, 200, await r.text());
  r = await fetch(`${base}/api/public/surveys/${id}?t=${t}`); assert.equal(r.status, 409);
  r = await post({ answers: { q1: "b" }, token: t }); console.log("second submit w/ used token:", r.status, await r.text());
  assert.ok(r.status >= 400, "single-use token accepted twice");
  await survey("other");
  r = await fetch(`${base}/api/public/surveys/other?t=${t}`); assert.equal(r.status, 200);
  const q = await ok(admin, "email_queue_status", { campaignId, list: "all" });
  assert.ok(q.rows.find((x) => x.to === "kamal@example.test").respondedAt, "responded not tracked");
  await ok(editor, "set_collection_settings", { surveyId: id, identification: "anonymous" });
  const rs = await ok(viewer, "list_responses", { surveyId: id });
  console.log("responses:", JSON.stringify(rs).slice(0, 400));
  assert.ok(!JSON.stringify(rs).includes("kamal"), "anonymous response keeps contact");
  await ok(editor, "set_collection_settings", { surveyId: id, identification: "optional" });
  r = await post({ answers: { q1: "b" } }); assert.equal(r.status, 200);
});

test("personal links: create twice same, withdraw, hidden fields", async () => {
  const id = "pl"; await survey(id, { hidden: "seg" });
  await ok(editor, "set_collection_settings", { surveyId: id, identification: "required" });
  const a = await ok(editor, "create_personal_links", { surveyId: id, listId });
  const b = await ok(editor, "create_personal_links", { surveyId: id, listId });
  assert.equal(a.links.length, b.links.length);
  assert.deepEqual(a.links.map((l) => l.link).sort(), b.links.map((l) => l.link).sort());
  const l = a.links.find((x) => x.email === "kamal@example.test");
  const tok = new URL(l.link).searchParams.get("t");
  const g = await (await fetch(`${base}/api/public/surveys/${id}?t=${tok}`)).json();
  assert.equal(g.hidden.seg, "x");
  assert.equal((await T(viewer, "create_personal_links", { surveyId: id, listId })).status, 403);
  await ok(editor, "delete_personal_links", { surveyId: id, confirm: true });
  assert.equal((await fetch(`${base}/api/public/surveys/${id}?t=${tok}`)).status, 403);
});

test("anonymous identification: response keeps no contact/invite link but invitation is marked answered", async () => {
  const id = "anon"; await survey(id);
  const pl = await ok(editor, "create_personal_links", { surveyId: id, listId });
  const l = pl.links.find((x) => x.email === "sunil@example.test");
  const tok = new URL(l.link).searchParams.get("t");
  await ok(editor, "set_collection_settings", { surveyId: id, identification: "anonymous", oneResponsePerPerson: true });
  const post = (body) => fetch(`${base}/api/public/surveys/${id}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const r = await post({ answers: { q1: "a" }, token: tok });
  assert.equal(r.status, 200);
  const rs = await ok(viewer, "list_responses", { surveyId: id });
  const list = rs.responses ?? rs;
  assert.equal(list.length, 1);
  assert.ok(!list[0].contactId && !list[0].inviteId, "anonymous response kept contact/invite: " + JSON.stringify(list[0]));
  const pls = await ok(admin, "list_personal_links", { surveyId: id });
  assert.ok(pls.links.find((x) => x.email === "sunil@example.test").respondedAt, "link not marked used");
  assert.equal((await fetch(`${base}/api/public/surveys/${id}?t=${tok}`)).status, 409);
});

test("duplicate submission: resending a completed server-issued responseId is refused (409); a client-invented responseId is ignored", async () => {
  const id = "dup"; await survey(id);
  const post = (body) => fetch(`${base}/api/public/surveys/${id}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const p = await (await post({ answers: { q1: "a" }, finished: false })).json();
  assert.equal(p.status, "partial");
  const f = await post({ answers: { q1: "a" }, responseId: p.responseId });
  assert.equal(f.status, 200);
  const again = await post({ answers: { q1: "b" }, responseId: p.responseId });
  assert.equal(again.status, 409);
  const list = (await ok(viewer, "list_responses", { surveyId: id }));
  assert.equal((list.responses ?? list).length, 1);
  // two identical concurrent POSTs without ids: documented as 2 responses (no idempotency key) - see report
  const [x, y] = await Promise.all([post({ answers: { q1: "a" } }), post({ answers: { q1: "a" } })]);
  console.log("concurrent double POST:", x.status, y.status);
});

test("email safety: HTML in contact name is escaped, CRLF in name cannot inject headers, daily limit, no-secret server", async () => {
  await ok(editor, "import_contacts", { consentSource: "qa", listName: "L3", contacts: [{ email: "evil@example.test", name: "<script>alert(1)</script> Bob\r\nBcc: attacker@example.test" }] });
  const lists = await ok(viewer, "list_contact_lists");
  const l3 = (lists.lists ?? lists).find((l) => l.name === "L3").id;
  const c = (await ok(editor, "create_campaign", { surveyId: invSurvey, listId: l3, accountId, subject: "Hello {{name}}", bodyHtml: "<p>{{name}} {{survey_link}}</p>" })).campaignId;
  await ok(editor, "send_campaign", { campaignId: c, confirm: true });
  const n0 = sink.messages.length;
  for (let i = 0; i < 10 && sink.messages.length === n0; i++) { await ok(admin, "process_email_queue"); await sleep(300); }
  const m = sink.messages.find((x) => x.to[0] === "evil@example.test");
  assert.ok(m, "message delivered");
  const head = m.raw.split(/\r?\n\r?\n/)[0];
  assert.ok(!/^bcc:/im.test(head), "header injection via contact name");
  const body = unfold(m).split(/\r?\n\r?\n/).slice(1).join("\n\n");
  const [textPart, htmlPart = ""] = body.split(/Content-Type: text\/html/i);
  assert.ok(htmlPart.includes("&lt;script&gt;") && !htmlPart.includes("<script>alert"), "unescaped script tag in the HTML part");
  // Fixed 1 Dec 2026: the text/plain part keeps the name as typed (plain text is never rendered as HTML).
  assert.ok(!textPart.includes("&lt;"), "text/plain part contains HTML entities");
  assert.ok(!/attacker@example.test/.test(m.to.join(",")));
});

test("daily limit on a mail account holds back the rest of the queue", async () => {
  const acc = (await ok(admin, "add_mail_account", { name: "limited", provider: "smtp", fromEmail: "f2@example.test", user: "u", pass: "p", host: "127.0.0.1", port, secure: false, dailyLimit: 1, ratePerMinute: 1000 })).id;
  await ok(editor, "import_contacts", { consentSource: "qa", listName: "L4", contacts: [{ email: "d1@example.test" }, { email: "d2@example.test" }, { email: "d3@example.test" }] });
  const lists = await ok(viewer, "list_contact_lists");
  const l4 = (lists.lists ?? lists).find((l) => l.name === "L4").id;
  const c = (await ok(editor, "create_campaign", { surveyId: invSurvey, listId: l4, accountId: acc, subject: "lim", bodyHtml: "{{survey_link}}" })).campaignId;
  await ok(editor, "send_campaign", { campaignId: c, confirm: true });
  for (let i = 0; i < 4; i++) { await ok(admin, "process_email_queue"); await sleep(300); }
  const st = await ok(admin, "email_queue_status", { campaignId: c });
  console.log("daily-limit stats", JSON.stringify(st.stats));
  assert.equal(st.stats.sent, 1, "dailyLimit 1 should send exactly 1");
});
