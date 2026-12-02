/**
 * GDPR over MCP: a real stdio client sets a survey's notice, consent and data classes, checks and publishes it,
 * reads responses (redacted by default: data an agent reads goes to its model provider), handles a person's
 * request (find, export, erase) and uses the records tools. Every tool that returns personal data writes an
 * audit entry naming the agent.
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
import { allTools, beforeTool } from "./server.js";

const dir = mkdtempSync(join(tmpdir(), "wx-mcp-gdpr-"));
const db = join(dir, "gdpr.db");
const secret = "test-secret-0123456789";
let client: Client;
let store: Store;

async function call<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  const body = JSON.parse(r.content[0]!.text);
  if (r.isError) throw new Error(`${name}: ${JSON.stringify(body)}`);
  return body as T;
}

before(async () => {
  client = new Client({ name: "gdpr-agent", version: "2" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--experimental-sqlite", "--no-warnings", fileURLToPath(new URL("./index.js", import.meta.url))],
      env: { ...(process.env as Record<string, string>), WEXMIRA_DB_URL: db, WEXMIRA_SECRET: secret, WEXMIRA_EXPORT_DIR: dir, WEXMIRA_BACKUP_DIR: join(dir, "backups"), WEXMIRA_BASE_URL: "https://surveys.test" },
      stderr: "ignore",
    }),
  );
  store = await Store.open(db, new Secrets(secret));
  store.env = {};
});

after(async () => {
  await client.close();
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

test("an agent makes a survey GDPR-ready: notice, consent, data classes, collection, retention; the check blocks publishing until then", async () => {
  await call("create_survey", {
    survey: {
      schemaVersion: 1,
      id: "clinic",
      title: "Clinic follow-up",
      settings: { identification: "optional" },
      pages: [
        {
          id: "p1",
          questions: [
            { id: "email", type: "open_text", inputType: "email", title: "Your email" },
            { id: "illness", type: "boolean", title: "Do you have a long-term illness?" },
            { id: "nps", type: "nps", title: "Would you recommend us?" },
            { id: "note", type: "open_text", title: "Anything else?" },
          ],
        },
      ],
    },
  });
  const first = await call<{ ok: boolean; errors: { path: string }[]; warnings: { message: string }[] }>("privacy_check", { surveyId: "clinic" });
  assert.equal(first.ok, false);
  assert.ok(first.errors.some((e) => e.path === "$.privacy.notice"));
  assert.ok(first.warnings.some((w) => /illness/.test(w.message) && /health/.test(w.message)));
  await assert.rejects(call("publish_survey", { surveyId: "clinic" }), /privacy settings need attention/);

  const inv = await call<{ items: { questionId: string; dataClass: string; suggested: string | null }[] }>("data_inventory", { surveyId: "clinic" });
  assert.equal(inv.items.find((i) => i.questionId === "illness")!.suggested, "special");
  await call("set_data_class", { surveyId: "clinic", questionId: "illness", dataClass: "special" });
  await call("set_privacy_notice", {
    surveyId: "clinic",
    short: "Acme Clinic uses your answers to improve care. They are kept for one year.",
    policyVersion: "2026-12",
    controllers: [{ name: "Acme Clinic", contact: "privacy@acme.example" }],
    purposes: [{ id: "care", text: "Improve care", lawfulBasis: "consent" }],
    retentionText: "One year",
  });
  await call("set_consent_items", { surveyId: "clinic", items: [{ id: "c_care", label: "I agree my answers, including health, are used to improve care", purposeId: "care", required: true }] });
  const blocked = await call<{ errors: { path: string }[] }>("privacy_check", { surveyId: "clinic" });
  assert.deepEqual(blocked.errors.map((e) => e.path), ["$.privacy.specialCategoryCondition"]);
  await call("set_privacy_audience", { surveyId: "clinic", specialCategoryCondition: { article9: "a", text: "Explicit consent" } });
  await call("set_privacy_collection", { surveyId: "clinic", ip: "truncated" });
  await call("set_retention_policy", { surveyId: "clinic", responsesDays: 365, partialsDays: 14 });
  const ok = await call<{ ok: boolean }>("privacy_check", { surveyId: "clinic" });
  assert.equal(ok.ok, true);
  const pub = await call<{ version: number }>("publish_survey", { surveyId: "clinic" });
  assert.equal(pub.version, 1);
  const notice = await call<{ text: string; sha256: string }>("get_privacy_notice", { surveyId: "clinic" });
  assert.match(notice.text, /Controller: Acme Clinic/);
  assert.match(notice.sha256, /^[0-9a-f]{64}$/);
  const settings = await call<{ privacy: { retention: { responsesDays: number } } }>("get_privacy_settings", { surveyId: "clinic" });
  assert.equal(settings.privacy.retention.responsesDays, 365);
});

test("agents get redacted responses by default; every personal read is audited with the agent's name; full access is an explicit setting", async () => {
  await store.submitResponse("clinic", { answers: { email: "mira@example.org", illness: true, nps: 9, note: "Call me at mira@example.org" }, consents: { c_care: true } }, { ip: "203.0.113.50" });
  const rows = await call<{ answers: Record<string, unknown>; ip: string | null }[]>("list_responses", { surveyId: "clinic" });
  assert.deepEqual([rows[0]!.answers.email, rows[0]!.answers.illness, rows[0]!.answers.nps, rows[0]!.answers.note, rows[0]!.ip], ["[redacted]", "[redacted]", 9, "Call me at [email]", null]);
  const stats = await call<{ responses: number }>("response_stats", { surveyId: "clinic" });
  assert.equal(stats.responses, 1, "aggregates still work");
  const log = await call<{ entries: { actor: string; detail: { tool: string; access: string } }[] }>("list_audit_log", { action: "read_personal_data" });
  // Reading the audit log is itself a personal-data read (newest first), then the list_responses call.
  assert.deepEqual(log.entries[0]!.detail, { tool: "list_audit_log", access: "redacted" });
  assert.equal(log.entries[1]!.actor, "mcp:gdpr-agent/2");
  assert.deepEqual(log.entries[1]!.detail, { tool: "list_responses", access: "redacted" });
  await call("update_settings", { settings: { "privacy.mcpPersonalData": "full" } });
  await new Promise((r) => setTimeout(r, 2100)); // the settings cache lives 2 s
  const full = await call<{ answers: Record<string, unknown> }[]>("list_responses", { surveyId: "clinic" });
  assert.equal(full[0]!.answers.email, "mira@example.org");
  await call("update_settings", { settings: { "privacy.mcpPersonalData": null } });
  const consents = await call<{ total: number; records: { itemId: string; granted: boolean; policyVersion: string }[] }>("list_consent_records", { surveyId: "clinic" });
  assert.deepEqual([consents.total, consents.records[0]!.itemId, consents.records[0]!.granted, consents.records[0]!.policyVersion], [1, "c_care", true, "2026-12"]);
});

test("a person's request over MCP: record it, find their data, write the copy, erase with confirmation", async () => {
  const req = await call<{ id: string; dueAt: string; type: string }>("create_subject_request", { type: "erasure", email: "mira@example.org", verification: "replied from the address" });
  assert.equal(req.type, "erasure");
  const found = await call<{ found: boolean; responses: unknown[]; consents: unknown[] }>("find_subject_data", { email: "mira@example.org" });
  assert.deepEqual([found.found, found.responses.length, found.consents.length], [true, 1, 1]);
  const copy = await call<{ dir: string; files: string[]; responses: number }>("export_subject_data", { email: "mira@example.org" });
  assert.equal(copy.responses, 1);
  const data = JSON.parse(readFileSync(join(copy.dir, "data.json"), "utf8"));
  assert.equal(data.format, "wexmira-subject-data");
  assert.ok(existsSync(join(copy.dir, "data.csv")) && existsSync(join(copy.dir, "data.html")));
  await assert.rejects(call("erase_subject_data", { email: "mira@example.org" }), /Invalid arguments/);
  const erased = await call<{ erased: { responses: number; consents: number } }>("erase_subject_data", { email: "mira@example.org", requestId: req.id, confirm: true });
  assert.deepEqual([erased.erased.responses, erased.erased.consents], [1, 1]);
  const done = await call<{ status: string }>("get_subject_request", { requestId: req.id });
  assert.equal(done.status, "done");
  assert.equal((await call<{ responses: unknown[] }>("find_subject_data", { email: "mira@example.org" })).responses.length, 0);
});

test("records tools: Art. 30 record, DPIA draft, data flows, breach register, retention dry run, backups, checklist, audit chain", async () => {
  const ropa = await call<{ entries: { surveyId: string; specialCategories: string[] }[]; markdown: string }>("generate_ropa");
  assert.deepEqual(ropa.entries.map((e) => [e.surveyId, e.specialCategories]), [["clinic", ["illness"]]]);
  const dpia = await call<{ screening: { likelyNeeded: boolean }; markdown: string }>("generate_dpia_draft", { surveyId: "clinic" });
  assert.match(dpia.markdown, /Data protection impact assessment \(draft\): Clinic follow-up/);
  const flows = await call<{ id: string }[]>("list_data_flows");
  await call("annotate_data_flow", { flowId: "hosting", country: "Germany", safeguard: "in the EEA" });
  assert.equal((await call<{ id: string; country: string }[]>("list_data_flows")).find((f) => f.id === "hosting")!.country, "Germany");
  assert.ok(flows.some((f) => f.id === "mcp:local"));
  const b = await call<{ id: string; deadlineAt: string; awareAt: string }>("log_breach", { title: "Export emailed to the wrong person", dataCategories: ["survey answers"], subjectsEstimate: 1 });
  assert.equal(Date.parse(b.deadlineAt) - Date.parse(b.awareAt), 72 * 3_600_000);
  const letter = await call<{ markdown: string }>("breach_notice_template", { breachId: b.id, kind: "authority" });
  assert.match(letter.markdown, /GDPR Art\. 33/);
  const scope = await call<{ responses: number }>("breach_scope", { since: new Date(Date.now() - 86_400_000).toISOString() });
  assert.equal(typeof scope.responses, "number");
  const dry = await call<{ dryRun: boolean }>("preview_retention_purge");
  assert.equal(dry.dryRun, true);
  await assert.rejects(call("run_retention_purge", {}), /Invalid arguments/);
  const backup = await call<{ name: string; encrypted: boolean }>("create_backup");
  assert.equal(backup.encrypted, true);
  assert.equal((await call<{ files: { name: string }[] }>("list_backups")).files[0]!.name, backup.name);
  const check = await call<{ items: { id: string; status: string }[] }>("compliance_checklist");
  assert.equal(check.items.find((i) => i.id === "secret")!.status, "ok");
  assert.equal((await call<{ ok: boolean }>("verify_audit_log")).ok, true);
});

test("every tool that returns personal data is flagged and writes an audit read event; GDPR administration needs an admin", async () => {
  const mem = await Store.open(":memory:");
  mem.env = {};
  const ctx = { store: mem, baseUrl: "http://x", exportDir: dir, actor: "mcp:probe" };
  const tools = allTools(ctx);
  const personal = tools.filter((t) => t.personal).map((t) => t.name);
  for (const n of ["list_responses", "export_responses", "preview_export", "open_text_table", "list_contacts", "list_suppressions", "export_pdf", "find_subject_data", "export_subject_data", "list_consent_records", "rectify_response", "list_subject_requests"]) assert.ok(personal.includes(n), `${n} is not flagged personal`);
  for (const t of tools.filter((x) => x.personal)) await beforeTool(ctx, t, { surveyId: "s1" });
  const log = await mem.listAudit({ action: "read_personal_data", limit: 500 });
  assert.equal(log.total, personal.length);
  assert.deepEqual(new Set(log.entries.map((e) => (e.detail as { tool: string }).tool)), new Set(personal));
  const erase = tools.find((t) => t.name === "erase_subject_data")!;
  await assert.rejects(beforeTool({ ...ctx, privacyAdmin: false }, erase, {}), /admin or a privacy officer/);
  await assert.rejects(beforeTool({ ...ctx, surveyAccess: () => false }, tools.find((t) => t.name === "list_responses")!, { surveyId: "s1" }), /don't have access/);
  assert.ok(tools.filter((t) => t.privacy).length >= 25);
  await mem.close();
});
