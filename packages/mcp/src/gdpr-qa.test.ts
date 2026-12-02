/**
 * Regression tests for QA's GDPR report on commit 835a4bb (3 Dec 2026): anonymous mode keeps nothing that links a
 * response to a person (no keyed hash, no contact-fed hidden fields, no exact answered time on the invitation),
 * tools that list people are redacted and audited for callers without personal-data access, erasure removes the
 * person's own copies, shared dashboards hide small groups and free text, editors get no personal data by
 * default, and the minor items (restricted counts, RoPA controller, external CSS, consent columns, officer alerts,
 * no NUL character in SQL parameters).
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { emailOfficerAlerts, generateRopa, NONE, roleAccess, Secrets, Store } from "@wexmira/db";
import { shareSafeData, toCsv, type DashboardData } from "@wexmira/exports";
import type { Ctx } from "./context.js";
import { allTools, beforeTool } from "./server.js";

const dir = mkdtempSync(join(tmpdir(), "wx-gdpr-qa-"));
let store: Store;
let ctx: Ctx;

/** Run a tool the way MCP and /api/tools do: input check, access check and audit, then the handler. */
async function run<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}, c: Ctx = ctx): Promise<T> {
  const t = allTools(c).find((x) => x.name === name);
  assert.ok(t, `no tool ${name}`);
  const parsed = t.input.parse(args) as Record<string, unknown>;
  await beforeTool(c, t, parsed);
  return (await t.handler(parsed)) as T;
}

const notice = { short: "Harbour Clinic uses your answers to improve care.", policyVersion: "2026-12" };
const survey = (id: string, identification: "anonymous" | "optional", extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  id,
  title: "Clinic visit",
  settings: { identification },
  hiddenFields: [{ id: "ref" }, { id: "email" }],
  privacy: {
    notice,
    controllers: [{ name: "Harbour Clinic", contact: "privacy@harbour.test", dpoContact: "dpo@harbour.test" }],
    purposes: [{ id: "improve", text: "Improve care", lawfulBasis: "consent" }],
    consent: { items: [{ id: "c1", purposeId: "improve", label: "I agree", required: true }] },
    retentionText: "12 months",
  },
  pages: [
    {
      id: "p1",
      questions: [
        { id: "mail", type: "open_text", inputType: "email", title: "Your email", dataClass: "personal" },
        { id: "nps", type: "nps", title: "Would you recommend us?" },
        { id: "note", type: "open_text", title: "Anything else?", dataClass: "none" },
      ],
    },
  ],
  ...extra,
});

before(async () => {
  store = await Store.open(":memory:", new Secrets("test-secret-0123456789"));
  store.env = {};
  ctx = { store, baseUrl: "http://x", exportDir: dir, actor: "mcp:qa", personalData: "full" };
  await run("create_survey", { survey: survey("anon", "anonymous") });
  await run("publish_survey", { surveyId: "anon" });
  await run("create_survey", { survey: survey("named", "optional") });
  await run("publish_survey", { surveyId: "named" });
});

after(async () => {
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

test("M-1..M-3, m-7: an anonymous response keeps no keyed email hash, no contact-fed hidden values and no exact answered time on the invitation; the check warns about hidden fields", async () => {
  const imp = await run<{ listId: string }>("import_contacts", { listName: "Hid", consentSource: "qa", contacts: [{ email: "hid@example.test", name: "Hid Den", attributes: { ref: "CUST-777" } }] });
  await run("create_personal_links", { surveyId: "anon", listId: imp.listId });
  const token = (await run<{ links: { token: string }[] }>("list_personal_links", { surveyId: "anon" })).links[0]!.token;
  const contact = (await store.findInvite(token))!;
  const r = await store.submitResponse(
    "anon",
    { answers: { mail: "bob@example.test", nps: 9 }, consents: { c1: true }, hidden: { ref: "CUST-777", email: "hid@example.test", campaign: "dec" } },
    { contactId: contact.contactId!, inviteId: token },
  );
  const row = (await store.db.selectFrom("responses").selectAll().where("id", "=", r.response!.id).executeTakeFirstOrThrow()) as Record<string, unknown>;
  assert.equal(row.subject_hash, null, "no keyed email hash");
  assert.equal(row.contact_id, null);
  assert.equal(row.invite_id, null);
  assert.deepEqual(JSON.parse(String(row.hidden_json)), { campaign: "dec" }, "contact values dropped, other hidden values kept");
  const consent = await store.db.selectFrom("consent_records").select("subject_hash").where("response_id", "=", r.response!.id).execute();
  assert.ok(consent.length && consent.every((c) => c.subject_hash === null));
  const link = await store.db.selectFrom("survey_links").select("responded_at").where("token", "=", token).executeTakeFirstOrThrow();
  assert.match(String(link.responded_at), /T12:00:00\.000Z$/, "day only");
  assert.notEqual(String(link.responded_at), String(row.completed_at));
  const found = await run<{ responses: { surveyId: string }[] }>("find_subject_data", { email: "bob@example.test" });
  assert.ok(!found.responses.some((x) => x.surveyId === "anon"), "the finder can't locate an anonymous answer by email");
  const check = await run<{ warnings: { message: string }[] }>("privacy_check", { surveyId: "anon" });
  assert.ok(check.warnings.some((w) => /anonymous/.test(w.message) && /hidden fields/.test(w.message)));

  // Identified surveys keep all of it.
  const named = await store.submitResponse("named", { answers: { mail: "bob@example.test", nps: 7 }, consents: { c1: true }, hidden: { ref: "X1" } });
  const nrow = await store.db.selectFrom("responses").select(["subject_hash", "hidden_json"]).where("id", "=", named.response!.id).executeTakeFirstOrThrow();
  assert.ok(nrow.subject_hash);
  assert.deepEqual(JSON.parse(String(nrow.hidden_json)), { ref: "X1" });
});

test("M-4: links, queue, suppressions and audit log are redacted for a caller without personal-data access, and each read is audited", async () => {
  const red: Ctx = { ...ctx, actor: "mcp:redacted", personalData: "redacted" };
  await run("suppress_email", { email: "gone@example.test" });
  await store.audit("web:admin", "import_contacts", "hid@example.test", { note: "for hid@example.test" });
  const before = (await store.listAudit({ action: "read_personal_data", limit: 500 })).total;
  const outputs = [
    await run("list_personal_links", { surveyId: "anon" }, red),
    await run("email_queue_status", { list: "all" }, red),
    await run("list_suppressions", {}, red),
    await run("list_audit_log", { limit: 100 }, red),
  ].map((o) => JSON.stringify(o));
  for (const o of outputs) assert.doesNotMatch(o, /hid@example\.test|gone@example\.test|Hid Den/);
  assert.match(outputs[0]!, /h\*\*\*@e\*\*\*\.test/);
  assert.equal((await store.listAudit({ action: "read_personal_data", limit: 500 })).total, before + 4);
  await assert.rejects(run("list_audit_log", { search: "hid@example.test" }, red), /personal-data access/);
  // Full access sees the addresses.
  assert.match(JSON.stringify(await run("list_personal_links", { surveyId: "anon" })), /hid@example\.test/);
});

test("M-5: erasure also deletes the copies made by export_subject_data", async () => {
  await store.submitResponse("named", { answers: { mail: "ann@example.test", nps: 10 }, consents: { c1: true } });
  const copy = await run<{ dir: string; files: string[] }>("export_subject_data", { email: "ann@example.test" });
  const files = copy.files.map((f) => join(copy.dir, f));
  assert.ok(files.every((f) => existsSync(f)) && readFileSync(files[0]!, "utf8").includes("ann@example.test"));
  const other = await run<{ dir: string; files: string[] }>("export_subject_data", { email: "bob@example.test" });
  const out = await run<{ erased: { exportFiles: number } }>("erase_subject_data", { email: "ann@example.test", confirm: true });
  assert.ok(out.erased.exportFiles >= 3);
  assert.ok(files.every((f) => !existsSync(f)), "the person's copies are gone");
  assert.ok(other.files.every((f) => existsSync(join(other.dir, f))), "someone else's copy stays");
});

test("M-6: shared dashboards hide everything under privacy.minCellSize, small groups and free text", () => {
  const layout = {
    items: [
      { kind: "widget", id: "w1", type: "chart", question: "nps", x: 0, y: 0, w: 6, h: 4 },
      { kind: "widget", id: "w2", type: "table", question: "note", x: 6, y: 0, w: 6, h: 4 },
      { kind: "widget", id: "w3", type: "kpi", metric: "responses", x: 0, y: 4, w: 3, h: 2 },
    ],
  } as unknown as Parameters<typeof shareSafeData>[1];
  const data = (base: number): DashboardData => ({
    base,
    total: base,
    counts: { complete: base },
    questions: {
      nps: { id: "nps", type: "nps", title: "NPS", answered: base, kind: "scale", base, counts: [] },
      note: { id: "note", type: "open_text", title: "Note", answered: base, kind: "text", base, texts: [{ responseId: "r", text: "My name is Zoltan Kovacs", at: null }], words: [{ word: "zoltan", count: 1 }], samples: ["My name is Zoltan Kovacs"] },
    },
    crosstabs: {},
    segments: {},
    kpis: { w3: { value: base, unit: "", label: "Responses", n: base } },
    errors: {},
  });
  const small = shareSafeData(data(3), layout, 5);
  assert.deepEqual([Object.keys(small.questions), Object.keys(small.kpis)], [[], []]);
  assert.match(small.errors.w1!, /fewer than 5/);
  const big = shareSafeData(data(12), layout, 5);
  assert.doesNotMatch(JSON.stringify(big), /Zoltan/);
  assert.ok(big.questions.nps && !big.questions.note);
  assert.match(big.errors.w2!, /Open-text/);
  assert.equal(big.kpis.w3!.value, 12);
});

test("M-7: editors and viewers get no personal data by default; deleting a response is GDPR administration", async () => {
  assert.deepEqual([roleAccess("admin"), roleAccess("editor"), roleAccess("viewer")], ["full", "redacted", "redacted"]);
  const del = allTools(ctx).find((t) => t.name === "delete_response")!;
  assert.equal(del.privacy, true);
  await assert.rejects(beforeTool({ ...ctx, privacyAdmin: false }, del, { responseId: "x" }), (e: Error & { status?: number }) => e.status === 403);
});

test("M-8: the empty-list placeholder bound in IN (...) has no NUL character (PostgreSQL refuses it)", () => {
  assert.ok(!NONE.includes("\u0000"));
});

test("m-3: response_summary leaves restricted responses out and counts them separately", async () => {
  const before = await run<{ counts: { complete: number }; restricted: number }>("response_summary", { surveyId: "named" });
  await run("restrict_subject", { email: "bob@example.test", restricted: true });
  const after = await run<{ counts: { complete: number }; restricted: number }>("response_summary", { surveyId: "named" });
  assert.equal(after.counts.complete, before.counts.complete - 1);
  assert.equal(after.restricted, before.restricted + 1);
});

test("m-4: the record of processing names the survey's controller, its DPO and the supervisory authority line", async () => {
  const r = await generateRopa(store);
  assert.match(r.markdown, /^Controller: Harbour Clinic/m);
  assert.match(r.markdown, /DPO: dpo@harbour\.test/);
  assert.match(r.markdown, /^Supervisory authority:/m);
});

test("m-5: custom CSS loading from another server is refused unless privacy.allowExternalAssets is on", async () => {
  await assert.rejects(run("set_custom_css", { surveyId: "named", css: ".q{background:url( 'https://evil.example/p.png' )}" }), (e: Error & { details?: string[] }) => /CSS was not saved/.test(e.message) && /another server/.test(String(e.details)));
  await run("set_custom_css", { surveyId: "named", css: ".q{color:red}" });
  store.env = { WEXMIRA_SETTING_PRIVACY_ALLOW_EXTERNAL_ASSETS: "true" };
  await run("set_custom_css", { surveyId: "named", css: ".q{background:url(https://cdn.example/p.png)}" });
  store.env = {};
});

test("m-6: per-survey access refusals carry HTTP status 403", async () => {
  const t = allTools(ctx).find((x) => x.name === "get_survey")!;
  await assert.rejects(beforeTool({ ...ctx, surveyAccess: () => false }, t, { surveyId: "named" }), (e: Error & { status?: number }) => e.status === 403);
});

test("m-8: response exports have a consent column per consent item", async () => {
  await store.submitResponse("named", { answers: { mail: "cy@example.test", nps: 8 }, consents: { c1: true } });
  const { survey: s } = await store.getPublished("named");
  const rows = (await store.listResponses("named", { status: ["complete"] })).map((r) => ({ ...r, consents: { c1: "granted" as const } }));
  const csv = toCsv(s, rows);
  const [head, first] = csv.replace(/^﻿/, "").split("\r\n");
  const i = head!.split(",").indexOf("consent_c1");
  assert.ok(i >= 0, head);
  assert.equal(first!.split(",")[i], "1");
  const states = await store.consentStates("named");
  assert.ok([...states.values()].every((m) => m.c1 === "granted"));
});

test("m-1: overdue requests are emailed to privacy.officerEmail once a day", async () => {
  await run("add_mail_account", { name: "Local", provider: "smtp", fromEmail: "wx@example.test", host: "127.0.0.1", port: 2525, user: "u", pass: "p", isDefault: true });
  store.env = { WEXMIRA_SETTING_PRIVACY_OFFICER_EMAIL: "officer@example.test" };
  await run("create_subject_request", { type: "access", email: "late@example.test", receivedAt: "2026-09-01T00:00:00.000Z" });
  assert.ok((await emailOfficerAlerts(store)) > 0);
  assert.equal(await emailOfficerAlerts(store), 0, "not twice the same day");
  const q = await store.db.selectFrom("email_queue").select("subject").where("to_email", "=", "officer@example.test").execute();
  assert.equal(q.length, 1);
  store.env = {};
});
