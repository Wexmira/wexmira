/**
 * End-to-end: a real MCP client talks to the server over stdio (as Claude
 * Code, Antigravity or Codex would), designs a survey with routing and
 * quotas, publishes it, sends invitations through a fake transport and
 * exports the answers.
 *
 * Runs on a temporary SQLite file, or on the server engine in
 * WEXMIRA_TEST_MCP_DB_URL (npm run test:engines sets it per engine).
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Secrets, Store } from "@wexmira/db";
import { dropAll, ensureDatabase } from "@wexmira/db/testing";
import { MailWorker, SmtpSink } from "@wexmira/mail";

const dir = mkdtempSync(join(tmpdir(), "sb-mcp-"));
const db = process.env.WEXMIRA_TEST_MCP_DB_URL ?? join(dir, "test.db");
const secret = "test-secret-0123456789";
const example = readFileSync(fileURLToPath(new URL("../../schema/examples/cx-nps.json", import.meta.url)), "utf8");
let client: Client;

async function call<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  const body = JSON.parse(r.content[0]!.text);
  if (r.isError) throw new Error(`${name}: ${JSON.stringify(body)}`);
  return body as T;
}

before(async () => {
  if (process.env.WEXMIRA_TEST_MCP_DB_URL) {
    await ensureDatabase(db);
    await dropAll(db);
  }
  client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--experimental-sqlite", "--no-warnings", fileURLToPath(new URL("./index.js", import.meta.url))],
      env: { ...(process.env as Record<string, string>), WEXMIRA_DB_URL: db, WEXMIRA_SECRET: secret, WEXMIRA_EXPORT_DIR: dir, WEXMIRA_BASE_URL: "https://surveys.test" },
      stderr: "ignore",
    }),
  );
});

after(async () => {
  await client.close();
  rmSync(dir, { recursive: true, force: true });
});

test("lists tools with JSON Schemas", async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const n of ["create_survey", "add_page", "add_question", "set_welcome_page", "set_ending", "add_logic_rule", "update_logic_rule", "set_quota", "simulate_response", "publish_survey", "export_responses", "add_mail_account", "send_campaign"]) {
    assert.ok(names.includes(n), `missing ${n}`);
  }
  assert.ok(tools.length >= 40, `only ${tools.length} tools`);
  const addQ = tools.find((t) => t.name === "add_question")!;
  assert.equal(addQ.inputSchema.type, "object");
});

test("designs a survey step by step through MCP", async () => {
  const s = await call<{ id: string; ok: boolean }>("create_survey", { title: "Support follow-up", id: "support" });
  assert.equal(s.id, "support");
  await call("set_welcome_page", { surveyId: "support", welcome: { title: "Two quick questions", estimatedMinutes: 1 } });
  await call("add_page", { surveyId: "support", page: { id: "p_csat", questions: [{ id: "csat", type: "csat", title: "How satisfied were you?", required: true }] } });
  await call("add_page", { surveyId: "support", page: { id: "p_why", questions: [{ id: "why", type: "open_text", title: "What went wrong?" }] } });
  // A rule pointing at a page that does not exist yet is saved but reported.
  const pending = await call<{ ok: boolean; errors: { message: string }[] }>("add_logic_rule", {
    surveyId: "support",
    pageId: "p_csat",
    id: "happy",
    if: { question: "csat", op: "gte", value: 4 },
    then: [{ type: "jumpTo", page: "p_thanks" }],
  });
  assert.equal(pending.ok, false);
  assert.match(pending.errors[0]!.message, /Unknown page 'p_thanks'/);
  await call("add_page", { surveyId: "support", page: { id: "p_thanks", questions: [{ id: "share", type: "boolean", title: "May we quote you?" }] } });
  const fixed = await call<{ ok: boolean }>("update_logic_rule", { surveyId: "support", ruleId: "happy", if: { question: "csat", op: "gte", value: 5 } });
  assert.equal(fixed.ok, true);

  const happy = await call<{ path: string[] }>("simulate_response", { surveyId: "support", answers: { csat: 5 } });
  assert.deepEqual(happy.path, ["p1", "p_csat", "p_thanks"]);
  const unhappy = await call<{ path: string[] }>("simulate_response", { surveyId: "support", answers: { csat: 2, why: "slow" } });
  assert.deepEqual(unhappy.path, ["p1", "p_csat", "p_why", "p_thanks"]);

  const logic = await call<{ rules: { id: string }[] }>("list_logic", { surveyId: "support" });
  assert.deepEqual(logic.rules.map((r) => r.id), ["happy"]);
});

test("stale revisions are refused", async () => {
  const s = await call<{ revision: number }>("get_survey", { surveyId: "support", format: "outline" });
  await assert.rejects(call("update_page", { surveyId: "support", pageId: "p_why", title: "Tell us more", expectedRevision: s.revision - 1 }), /changed/);
});

test("quotas, publish, invitations, unsubscribe and exports", async () => {
  await call("create_survey", { survey: JSON.parse(example) });
  await call("set_quota", { surveyId: "cx-nps-2027q1", quota: { id: "q_buyers", name: "Buyers", limit: 1, when: { question: "role", op: "equals", value: "buyer" }, checkAfterPage: "screener" } });
  const full = await call<{ ending: string; quotaFull: string }>("simulate_response", { surveyId: "cx-nps-2027q1", answers: { role: "buyer" }, quotaCounts: { q_buyers: 1 } });
  assert.equal(full.ending, "quota_full");
  const pub = await call<{ version: number; link: string }>("publish_survey", { surveyId: "cx-nps-2027q1", note: "first wave" });
  assert.equal(pub.version, 1);

  // QA: an account without a password or OAuth2 could never log in, so it is refused up front.
  await assert.rejects(call("add_mail_account", { name: "No login", provider: "smtp", fromEmail: "x@example.com", user: "u" }), /password .*or OAuth2 is needed/);
  await assert.rejects(call("add_mail_account", { name: "Empty pass", provider: "smtp", fromEmail: "x@example.com", user: "u", pass: "" }), /OAuth2 is needed/);
  const acct = await call<{ id: string }>("add_mail_account", { name: "Work Gmail", provider: "gmail", fromEmail: "cx@example.com", user: "cx@example.com", pass: "app-password", ratePerMinute: 2, isDefault: true });
  const contacts = await call<{ listId: string; imported: number }>("import_contacts", {
    listName: "Q1 customers",
    consentSource: "test",
    contacts: [
      { email: "a@example.com", name: "Ann Perera", attributes: { segment: "smb", customer_id: "C1" } },
      { email: "b@example.com", name: "Bo Silva", attributes: { segment: "enterprise", customer_id: "C2" } },
      { email: "c@example.com", name: "Cy Fernando" },
      { email: "not-an-email" },
    ],
  });
  assert.equal(contacts.imported, 3);
  await call("suppress_email", { email: "c@example.com", reason: "unsubscribe" });
  await assert.rejects(call("create_campaign", { surveyId: "cx-nps-2027q1", listId: contacts.listId, subject: "Hi", bodyHtml: "<p>No link</p>" }), /survey_link/);
  const camp = await call<{ campaignId: string }>("create_campaign", {
    surveyId: "cx-nps-2027q1",
    listId: contacts.listId,
    accountId: acct.id,
    subject: "{{first_name}}, 2 minutes for us?",
    bodyHtml: '<p>Hi {{first_name}},</p><p><a href="{{survey_link}}">Start the survey</a></p>',
  });
  const preview = await call<{ subject: string; html: string }>("preview_campaign_email", { campaignId: camp.campaignId });
  assert.equal(preview.subject, "Sample, 2 minutes for us?");
  assert.match(preview.html, /Unsubscribe/);
  // QA 1 Dec 2026: the preview for one contact uses that contact's name and attributes.
  const forAnn = await call<{ subject: string; text: string; contactFound: boolean }>("preview_campaign_email", { campaignId: camp.campaignId, email: "A@example.com" });
  assert.equal(forAnn.subject, "Ann, 2 minutes for us?");
  assert.equal(forAnn.contactFound, true);
  assert.match(forAnn.text, /Hi Ann,/);
  const unknown = await call<{ subject: string; contactFound: boolean }>("preview_campaign_email", { campaignId: camp.campaignId, email: "zz@example.com" });
  assert.equal(unknown.contactFound, false);
  assert.equal(unknown.subject, ", 2 minutes for us?");
  await assert.rejects(call("send_campaign", { campaignId: camp.campaignId }), /Invalid arguments/);
  const sent = await call<{ queued: number; skippedSuppressed: number }>("send_campaign", { campaignId: camp.campaignId, confirm: true });
  assert.deepEqual([sent.queued, sent.skippedSuppressed], [2, 1]);

  // The worker runs in this process with a fake transport (no real SMTP in tests).
  const store = await Store.open(db, new Secrets(secret));
  const outbox: { to: string; subject: string; headers?: Record<string, string>; html: string }[] = [];
  const worker = new MailWorker(store, {
    baseUrl: "https://surveys.test",
    transportFactory: () => ({ send: async (m) => (outbox.push(m), { messageId: `<${outbox.length}@test>` }), verify: async () => {}, close: () => {} }),
  });
  const tick = await worker.tick();
  assert.equal(tick.sent, 2);
  assert.equal(outbox[0]!.headers!["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.match(outbox[0]!.html, /https:\/\/surveys\.test\/s\/cx-nps-2027q1\?t=/);
  assert.ok(!outbox.some((m) => m.to === "c@example.com"));

  // Two respondents answer; the second buyer hits the full quota.
  const [ann] = (await store.listQueue({ campaignId: camp.campaignId, status: "sent" })).filter((r) => r.toEmail === "a@example.com");
  await store.submitResponse("cx-nps-2027q1", { answers: { role: "buyer", nps: 9, promoter_why: "Fast, “friendly” support ✓", attributes: { ease: "c5", speed: "c4", support: "c5" }, contact_ok: true }, hidden: { segment: "smb", customer_id: "C1" } }, { inviteId: ann!.token });
  const second = await store.submitResponse("cx-nps-2027q1", { answers: { role: "buyer", nps: 3 } });
  assert.equal(second.response!.status, "quota_full");
  await store.submitResponse("cx-nps-2027q1", { answers: { role: "user", nps: 4, detractor_why: ["price", "other"], attributes: { ease: "c2", speed: "c1", support: "c3" }, contact_ok: false }, otherText: { detractor_why: "Billing errors" } });
  assert.equal((await store.queueStats(camp.campaignId)).responded, 1);
  await store.close();

  const summary = await call<{ counts: Record<string, number>; quotas: Record<string, number> }>("response_summary", { surveyId: "cx-nps-2027q1" });
  assert.deepEqual(summary.counts, { partial: 0, complete: 2, screenout: 0, quota_full: 1 });
  assert.equal(summary.quotas.q_buyers, 1);

  for (const format of ["csv", "xlsx", "sav"]) {
    const ex = await call<{ path: string; rows: number }>("export_responses", { surveyId: "cx-nps-2027q1", format, path: join(dir, `out.${format}`) });
    assert.equal(ex.rows, 2);
    assert.ok(existsSync(ex.path));
  }
  const csv = readFileSync(join(dir, "out.csv"), "utf8");
  assert.ok(csv.startsWith("﻿response_id,status"));
  assert.match(csv, /detractor_why_price/);
  assert.match(csv, /Billing errors/);
  const sav = readFileSync(join(dir, "out.sav"));
  assert.equal(sav.subarray(0, 4).toString(), "$FL2");
});

test("M1 tools: SurveyJS import, panels, expressions, quiz, randomisation, translations", async () => {
  const imported = await call<{ id: string; ok: boolean; importWarnings: string[] }>("import_surveyjs_json", {
    id: "sjs",
    json: JSON.stringify({
      title: "Imported",
      pages: [
        { name: "p1", elements: [{ type: "radiogroup", name: "color", title: "Colour?", isRequired: true, choices: ["red", "green", "none"], correctAnswer: "green" }] },
        { name: "p2", visibleIf: "{color} = 'red'", elements: [{ type: "comment", name: "why_red", title: "Why red?" }] },
      ],
    }),
  });
  assert.equal(imported.id, "sjs");
  assert.equal(imported.ok, true);

  await call("add_page", { surveyId: "sjs", page: { id: "p3", questions: [{ id: "box", type: "panel", title: "Box", questions: [{ id: "qty", type: "open_text", inputType: "number", title: "Qty" }] }] } });
  await call("add_question", { surveyId: "sjs", pageId: "box", question: { id: "price", type: "open_text", inputType: "number", title: "Price" } });
  await call("add_question", { surveyId: "sjs", pageId: "p3", question: { id: "total", type: "expression", title: "Total", expression: "{q.qty} * {q.price}" } });
  await call("set_randomization", { surveyId: "sjs", targetId: "color", randomize: true, fixedOptions: ["none"] });
  await call("duplicate_page", { surveyId: "sjs", pageId: "p3", newId: "p4" });
  const fmt = await call<{ functions: Record<string, string> }>("get_survey_format", { part: "expressions" });
  assert.ok(fmt.functions.iif);

  const sim = await call<{ path: string[]; answers: Record<string, unknown>; quiz: { score: number } }>("simulate_response", { surveyId: "sjs", answers: { color: "green", qty: 3, price: 4 } });
  assert.deepEqual(sim.path, ["p1", "p3", "p4"]);
  assert.equal(sim.answers.total, 12);
  assert.equal(sim.quiz.score, 1);

  const tr = await call<{ missing: number; texts: { key: string }[] }>("get_translations", { surveyId: "sjs", language: "ta", missingOnly: true });
  assert.ok(tr.texts.some((t) => t.key === "color.options.green"));
  const set = await call<{ ok: boolean }>("set_translation", { surveyId: "sjs", language: "ta", texts: { "color.title": "நிறம்?" } });
  assert.equal(set.ok, true);
  const full = await call<{ survey: { languages: string[]; pages: { questions: { id: string; options?: { id: string; fixed?: boolean }[] }[] }[] } }>("get_survey", { surveyId: "sjs" });
  assert.deepEqual(full.survey.languages, ["en", "ta"]);
  assert.equal(full.survey.pages[0]!.questions[0]!.options!.find((o) => o.id === "none")!.fixed, true);
  await assert.rejects(call("set_translation", { surveyId: "sjs", language: "ta", texts: { "nope.title": "x" } }), /Unknown text keys/);
});

test("duplicates, summarises and deletes surveys", async () => {
  await call("create_survey", { survey: { ...JSON.parse(example), id: "stats" } });
  await call("publish_survey", { surveyId: "stats" });
  const copy = await call<{ id: string; title: string; status: string }>("duplicate_survey", { surveyId: "stats" });
  assert.equal(copy.title, "How are we doing? (copy)");
  assert.equal(copy.status, "draft");
  const stats = await call<{ responses: number; questions: { id: string; kind: string }[] }>("response_stats", { surveyId: "stats" });
  assert.equal(stats.responses, 0);
  assert.equal(stats.questions.find((q) => q.id === "nps")!.kind, "scale");
  await call("set_survey_status", { surveyId: copy.id, status: "archived" });
  const all = await call<{ id: string }[]>("list_surveys", { includeArchived: true });
  assert.ok(all.some((s) => s.id === copy.id));
  await assert.rejects(call("delete_survey", { surveyId: copy.id }), /Invalid arguments/);
  const del = await call<{ deleted: string }>("delete_survey", { surveyId: copy.id, confirm: true });
  assert.equal(del.deleted, copy.id);
  await assert.rejects(call("get_survey", { surveyId: copy.id }), /No survey/);
});

test("email management: accounts over real SMTP, contacts and lists, campaigns, queue retries, suppressions", async () => {
  const sink = new SmtpSink({ users: { team: "app-pass" }, rcptReply: (a) => (a.startsWith("later@") ? { code: 451 } : undefined) });
  const port = await sink.listen();
  try {
    await call("create_survey", { survey: { ...JSON.parse(example), id: "mail" } });
    await call("publish_survey", { surveyId: "mail" });
    const acct = await call<{ id: string }>("add_mail_account", { name: "Local SMTP", provider: "smtp", fromEmail: "team@example.com", host: "127.0.0.1", port, secure: false, user: "team", pass: "wrong" });
    await assert.rejects(call("test_mail_account", { accountId: acct.id }), /Login failed/);
    const fixed = await call<{ verifiedAt: string | null; ratePerMinute: number; isDefault: boolean }>("update_mail_account", { accountId: acct.id, pass: "app-pass", ratePerMinute: 50, isDefault: true });
    assert.deepEqual([fixed.verifiedAt, fixed.ratePerMinute, fixed.isDefault], [null, 50, true]);
    await call("test_mail_account", { accountId: acct.id, sendTo: "me@example.com" });
    assert.equal(sink.messages.at(-1)!.to[0], "me@example.com");

    const imp = await call<{ listId: string }>("import_contacts", { listName: "Pilot", consentSource: "pilot customers", contacts: [{ email: "ann@example.com", name: "Ann" }, { email: "later@example.com" }, { email: "gone@example.com" }] });
    await assert.rejects(call("import_contacts", { listId: "nope", consentSource: "x", contacts: [{ email: "z@example.com" }] }), /No list 'nope'/);
    const lists = await call<{ id: string; name: string; members: number }[]>("list_contact_lists");
    assert.deepEqual(lists.find((l) => l.id === imp.listId)!.members, 3);
    const found = await call<{ total: number; contacts: { id: string; email: string }[] }>("list_contacts", { listId: imp.listId, search: "gone" });
    assert.equal(found.total, 1);
    await call("delete_contact", { contactId: found.contacts[0]!.id, confirm: true });
    await call("rename_contact_list", { listId: imp.listId, name: "Pilot wave" });

    const camp = await call<{ campaignId: string }>("create_campaign", { surveyId: "mail", listId: imp.listId, subject: "Quick one", bodyHtml: "<p>{{survey_link}}</p>", reminders: [{ afterDays: 3 }] });
    await assert.rejects(call("update_campaign", { campaignId: camp.campaignId, bodyHtml: "<p>no link</p>" }), /survey_link/);
    await call("update_campaign", { campaignId: camp.campaignId, subject: "{{first_name}}, a quick one?" });
    const draft = await call<{ status: string; recipients: { members: number }; accountName: string; listName: string }>("get_campaign", { campaignId: camp.campaignId });
    assert.deepEqual([draft.status, draft.recipients.members, draft.accountName, draft.listName], ["draft", 2, "Local SMTP", "Pilot wave"]);
    await call("send_campaign", { campaignId: camp.campaignId, confirm: true });
    await assert.rejects(call("update_campaign", { campaignId: camp.campaignId, subject: "x" }), /only drafts/);
    await assert.rejects(call("delete_campaign", { campaignId: camp.campaignId, confirm: true }), /cancel it first/);
    await assert.rejects(call("remove_mail_account", { accountId: acct.id, confirm: true }), /still has 2 emails waiting/);

    const pass = await call<{ sent: number; failed: number }>("process_email_queue");
    assert.deepEqual([pass.sent, pass.failed], [1, 1]);
    assert.equal(sink.messages.at(-1)!.headers.subject, "Ann, a quick one?");
    const q = await call<{ stats: Record<string, number>; rows: { id: string; to: string; status: string; attempts: number; lastError: string }[] }>("email_queue_status", { campaignId: camp.campaignId, list: "all" });
    const later = q.rows.find((r) => r.to === "later@example.com")!;
    assert.deepEqual([later.status, later.attempts], ["queued", 1], "451 waits for a retry");
    assert.match(later.lastError, /451/);
    await call("cancel_email", { queueId: later.id });
    await assert.rejects(call("retry_failed_emails", { queueId: later.id }), /not a failed email/);
    const done = await call<{ status: string; stats: Record<string, number> }[]>("list_campaigns", { surveyId: "mail" });
    assert.deepEqual([done[0]!.status, done[0]!.stats.sent, done[0]!.stats.cancelled], ["done", 1, 1]);

    await call("suppress_email", { email: "x@example.com" });
    await call("unsuppress_email", { email: "x@example.com" });
    await call("suppress_email", { email: "y@example.com", reason: "unsubscribe" });
    await assert.rejects(call("unsuppress_email", { email: "y@example.com" }), /only they can opt in again/);

    await call("delete_campaign", { campaignId: camp.campaignId, confirm: true });
    await call("delete_contact_list", { listId: imp.listId, confirm: true });
    await call("remove_mail_account", { accountId: acct.id, confirm: true });
    assert.ok(!(await call<{ id: string }[]>("list_mail_accounts")).some((a) => a.id === acct.id));
  } finally {
    await sink.close();
  }
});

test("collection tools: share links, embed code, collection settings, personal links", async () => {
  await call("create_survey", { survey: { ...JSON.parse(example), id: "collect" } });
  const draft = await call<{ link: string; collection: { accepting: boolean; reason: string } }>("get_share_links", { surveyId: "collect" });
  assert.equal(draft.link, "https://surveys.test/s/collect");
  assert.deepEqual([draft.collection.accepting, draft.collection.reason], [false, "not published yet"]);
  await call("publish_survey", { surveyId: "collect" });
  const share = await call<{ linkWithParams: string; embedHtml: string; hiddenFields: string[]; collection: { accepting: boolean } }>("get_share_links", { surveyId: "collect", hidden: { segment: "smb" } });
  assert.equal(share.linkWithParams, "https://surveys.test/s/collect?segment=smb");
  assert.match(share.embedHtml, /^<iframe src="https:\/\/surveys\.test\/s\/collect\?segment=smb"/);
  assert.deepEqual(share.hiddenFields, ["customer_id", "segment"]);
  assert.equal(share.collection.accepting, true);
  await assert.rejects(call("get_share_links", { surveyId: "collect", hidden: { nope: "1" } }), /Not hidden fields of this survey: nope/);
  await assert.rejects(call("get_share_links", { surveyId: "collect", language: "fr" }), /no 'fr' translation/);

  const set = await call<{ collection: { closeAt: string; responseLimit: number; identification: string; accepting: boolean } }>("set_collection_settings", {
    surveyId: "collect",
    closeAt: "2030-01-31T18:00:00+05:30",
    responseLimit: 200,
    identification: "required",
  });
  assert.deepEqual([set.collection.responseLimit, set.collection.identification, set.collection.accepting], [200, "required", true]);
  const cleared = await call<{ collection: { closeAt: string | null; responseLimit: number | null } }>("set_collection_settings", { surveyId: "collect", closeAt: null, responseLimit: null });
  assert.deepEqual([cleared.collection.closeAt, cleared.collection.responseLimit], [null, null]);
  const s = await call<{ survey: { settings: Record<string, unknown> } }>("get_survey", { surveyId: "collect" });
  assert.equal(s.survey.settings.identification, "required", "other settings are kept");

  const imp = await call<{ listId: string }>("import_contacts", { listName: "SMS wave", consentSource: "test", contacts: [{ email: "s1@example.com", name: "Sam", attributes: { segment: "smb" } }, { email: "s2@example.com" }] });
  const made = await call<{ created: number; links: { email: string; link: string }[] }>("create_personal_links", { surveyId: "collect", listId: imp.listId, label: "SMS" });
  assert.equal(made.created, 2);
  assert.ok(made.links.every((l) => /^https:\/\/surveys\.test\/s\/collect\?t=[\w-]{24}$/.test(l.link)));
  const again = await call<{ created: number; existing: number }>("create_personal_links", { surveyId: "collect", listId: imp.listId });
  assert.deepEqual([again.created, again.existing], [0, 2]);
  const listed = await call<{ total: number; responded: number; links: { token: string }[] }>("list_personal_links", { surveyId: "collect" });
  assert.deepEqual([listed.total, listed.responded], [2, 0]);
  const del = await call<{ deleted: number }>("delete_personal_links", { surveyId: "collect", tokens: [listed.links[0]!.token], confirm: true });
  assert.equal(del.deleted, 1);
});

test("export tools: codebook, preview and filtered exports", async () => {
  const cb = await call<{ version: number; variables: { name: string; label: string; measure: string; valueLabels?: { value: number; label: string }[] }[] }>("get_codebook", { surveyId: "cx-nps-2027q1", questions: ["role", "nps"], meta: false });
  assert.deepEqual(cb.variables.map((v) => v.name), ["customer_id", "segment", "role", "nps", "var_detractor_score"], "hidden fields and calculated variables stay");
  assert.equal(cb.variables.find((v) => v.name === "nps")!.measure, "scale");
  assert.ok(cb.variables.find((v) => v.name === "role")!.valueLabels!.length >= 3);
  await assert.rejects(call("get_codebook", { surveyId: "cx-nps-2027q1", questions: ["nope"] }), /Not questions of version 1: nope/);

  const pv = await call<{ total: number; columns: string[]; rows: unknown[][] }>("preview_export", { surveyId: "cx-nps-2027q1", questions: ["role"], meta: false, labels: true, rows: 1 });
  assert.equal(pv.total, 2);
  assert.deepEqual(pv.columns, ["customer_id", "segment", "role", "var_detractor_score"]);
  assert.equal(pv.rows.length, 1);
  assert.equal(typeof pv.rows[0]![2], "string", "labels instead of codes");
  const none = await call<{ total: number }>("preview_export", { surveyId: "cx-nps-2027q1", until: "2020-01-01T00:00:00Z" });
  assert.equal(none.total, 0);

  const ex = await call<{ path: string; rows: number; columns: number }>("export_responses", { surveyId: "cx-nps-2027q1", format: "csv", questions: ["nps"], meta: false, header: "labels", path: join(dir, "slim.csv") });
  assert.deepEqual([ex.rows, ex.columns], [2, 4]);
  assert.match(readFileSync(ex.path, "utf8").split("\r\n")[0]!, /How likely/);
});

test("drafts and versions: save_draft, publish, compare, restore (live and draft), unpublish, responses per version", async () => {
  await call("create_survey", { survey: { ...JSON.parse(example), id: "ver" } });
  const p1 = await call<{ version: number; previous: number | null }>("publish_survey", { surveyId: "ver", note: "launch" });
  assert.deepEqual([p1.version, p1.previous], [1, null]);
  let s = await call<{ revision: number; liveVersion: number; unpublishedChanges: boolean }>("get_survey", { surveyId: "ver", format: "outline" });
  assert.deepEqual([s.liveVersion, s.unpublishedChanges], [1, false]);

  // Edit the draft: respondents still get v1.
  await call("update_survey_settings", { surveyId: "ver", title: "How are we doing in 2027?", expectedRevision: s.revision });
  s = await call("get_survey", { surveyId: "ver", format: "outline" });
  assert.equal(s.unpublishedChanges, true);
  const live = await call<{ version: number; survey: { title: string } }>("get_version", { surveyId: "ver", version: "live" });
  assert.deepEqual([live.version, live.survey.title], [1, "How are we doing?"]);
  const diff = await call<{ from: number; to: string; changes: { area: string; fields: { path: string; before: string; after: string }[] }[] }>("compare_versions", { surveyId: "ver" });
  assert.deepEqual([diff.from, diff.to], [1, "draft"]);
  assert.deepEqual(diff.changes[0]!.fields[0], { path: "title", before: "How are we doing?", after: "How are we doing in 2027?" });

  const saved = await call<{ draftNote: string; unpublishedChanges: { changed: number } }>("save_draft", { surveyId: "ver", note: "new title for review" });
  assert.equal(saved.draftNote, "new title for review");
  assert.equal(saved.unpublishedChanges.changed, 1);
  await assert.rejects(call("save_draft", { surveyId: "ver", survey: { title: "no pages" } }), /does not fit/);
  assert.equal((await call<{ version: number }>("publish_survey", { surveyId: "ver", note: "2027 title" })).version, 2);

  // A response to v2, then roll the live version back to v1 and answer again.
  const store = await Store.open(db, new Secrets(secret));
  const answers = { nps: 9, csat: 5, role: "buyer", use_case: ["reporting"] };
  const r2 = await store.submitResponse("ver", { answers, finished: false });
  assert.equal(r2.response!.version, 2);
  const back = await call<{ publishedVersion: number; message: string }>("restore_version", { surveyId: "ver", version: 1, target: "live", note: "title confused people" });
  assert.equal(back.publishedVersion, 1);
  assert.equal((await store.submitResponse("ver", { answers, finished: false })).response!.version, 1);

  const hist = await call<{ liveVersion: number; draft: { unpublishedChanges: boolean }; versions: { version: number; live: boolean; responses: number; publishedBy: string; note: string }[]; history: { action: string; version: number; fromVersion: number | null }[] }>("list_versions", { surveyId: "ver" });
  assert.equal(hist.liveVersion, 1);
  assert.equal(hist.draft.unpublishedChanges, true, "the draft (v2 content) differs from the live v1");
  assert.deepEqual(hist.versions.map((v) => [v.version, v.live, v.responses, v.publishedBy, v.note]), [[1, true, 1, "mcp:test/1", "launch"], [2, false, 1, "mcp:test/1", "2027 title"]]);
  assert.deepEqual(hist.history.map((h) => [h.action, h.version, h.fromVersion]), [["switch", 1, 2], ["publish", 2, 1], ["save_draft", null, null], ["publish", 1, null]]);
  const onlyV2 = await call<{ version: number }[]>("list_responses", { surveyId: "ver", status: ["partial"], versions: [2] });
  assert.deepEqual(onlyV2.map((r) => r.version), [2]);
  assert.deepEqual((await call<{ byVersion: Record<string, number> }>("response_summary", { surveyId: "ver" })).byVersion, { 1: 1, 2: 1 });

  // Copy v1 into the draft, then unpublish and bring v2 back.
  await call("restore_version", { surveyId: "ver", version: 1, target: "draft" });
  assert.equal((await call<{ title: string }>("get_survey", { surveyId: "ver", format: "outline" })).title, "How are we doing?");
  const off = await call<{ status: string }>("unpublish_survey", { surveyId: "ver" });
  assert.equal(off.status, "draft");
  await assert.rejects(store.submitResponse("ver", { answers }), /is draft/);
  await assert.rejects(call("unpublish_survey", { surveyId: "ver" }), /already unpublished/);
  const on = await call<{ status: string; publishedVersion: number }>("restore_version", { surveyId: "ver", version: 2, target: "live" });
  assert.deepEqual([on.status, on.publishedVersion], ["open", 2]);
  await assert.rejects(call("restore_version", { surveyId: "ver", version: 7, target: "live" }), /no version 7/);
  await store.close();
});

test("admin tools: settings (no secrets over MCP), overview, health, audit log, connection test", async () => {
  const general = await call<{ key: string; value: unknown; source: string }[]>("get_settings", { group: "general" });
  assert.equal(general.find((s) => s.key === "general.baseUrl")!.source, "env");
  const up = await call<{ changed: string[]; settings: { key: string; value: unknown }[] }>("update_settings", { settings: { "general.name": "CX Lab", "themes.defaultPreset": "dark", "general.timezone": "Asia/Colombo" } });
  assert.deepEqual(up.changed, ["general.name", "themes.defaultPreset", "general.timezone"]);
  await assert.rejects(call("update_settings", { settings: { "email.bounceWebhookSecret": "x" } }), /only be changed in the web admin/);
  await assert.rejects(call("update_settings", { settings: { "general.baseUrl": "https://x.io" } }), /environment variable/);
  await assert.rejects(call("update_settings", { settings: { "security.sessionHours": 0 } }), /at least 1/);

  // New surveys start with the admin's defaults.
  const fresh = await call<{ id: string }>("create_survey", { title: "Defaults" });
  const doc = await call<{ survey: { theme?: { preset: string }; settings?: { timeZone: string } } }>("get_survey", { surveyId: fresh.id });
  assert.deepEqual([doc.survey.theme?.preset, doc.survey.settings?.timeZone], ["dark", "Asia/Colombo"]);
  await call("update_settings", { settings: { "themes.defaultPreset": null, "general.timezone": null } });

  const o = await call<{ surveys: { total: number }; versions: number; responses: { perDay: unknown[] } }>("admin_overview");
  assert.ok(o.surveys.total >= 2 && o.versions >= 2);
  assert.equal(o.responses.perDay.length, 14);
  const h = await call<{ app: { version: string }; database: { migrations: { pending: number[]; latest: number } }; tables: Record<string, number>; queue: { paused: boolean } }>("system_health");
  assert.deepEqual(h.database.migrations.pending, []);
  assert.equal(h.database.migrations.latest, 8);
  assert.match(h.app.version, /^\d+\.\d+\.\d+/);
  assert.equal(h.queue.paused, false);
  const log = await call<{ total: number; entries: { action: string; actor: string }[]; actions: string[] }>("list_audit_log", { action: "update_settings" });
  assert.ok(log.total >= 2 && log.entries.every((e) => e.action === "update_settings" && e.actor === "mcp:test/1"));
  assert.ok(log.actions.includes("publish_survey"));

  const ok = await call<{ ok: boolean; contents: string }>("test_database_connection", { url: `sqlite:${join(dir, "not-there-yet.db")}` });
  assert.deepEqual([ok.ok, ok.contents], [true, "empty"]);
  const bad = await call<{ ok: boolean; error: string; target: string }>("test_database_connection", { url: "postgres://wx:hunter2secret@127.0.0.1:1/wx" });
  assert.equal(bad.ok, false);
  assert.ok(!JSON.stringify(bad).includes("hunter2secret"), "the password never comes back");
  const weird = await call<{ ok: boolean; error: string }>("test_database_connection", { url: "oracle://x" });
  assert.match(weird.error, /Unsupported/);
});
