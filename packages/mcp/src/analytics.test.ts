/**
 * Analytics over a real stdio MCP session: analyze_question with filters,
 * crosstab, nps_by_segment, open_text_table, saved dashboards, and the
 * Creator tools (convert_question) the web UI shares with agents.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Store } from "@wexmira/db";

const dir = mkdtempSync(join(tmpdir(), "wx-an-"));
const db = join(dir, "an.db");
let client: Client;
let store: Store;

async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  const body = JSON.parse(r.content[0]!.text);
  if (r.isError) throw new Error(`${name}: ${JSON.stringify(body)}`);
  return body;
}

before(async () => {
  client = new Client({ name: "an", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--experimental-sqlite", "--no-warnings", fileURLToPath(new URL("./index.js", import.meta.url))],
      env: { ...(process.env as Record<string, string>), WEXMIRA_DB_URL: db, WEXMIRA_SECRET: "an-secret-0123456789", WEXMIRA_EXPORT_DIR: dir },
      stderr: "ignore",
    }),
  );
  store = await Store.open(db);
  const survey = JSON.parse(readFileSync(new URL("../../schema/examples/cx-nps.json", import.meta.url), "utf8"));
  await call("create_survey", { survey });
  await call("publish_survey", { surveyId: "cx-nps-2027q1" });
  const answers = [
    ...[10, 10, 9, 9, 9, 10, 8, 9, 10, 7].map((nps) => ({ role: "buyer", nps, ...(nps >= 9 ? { promoter_why: "great support and fair price" } : {}) })),
    ...[2, 5, 6, 3, 8, 6, 9, 4, 0, 6].map((nps) => ({ role: "user", nps, ...(nps <= 6 ? { detractor_why: ["price"] } : nps >= 9 ? { promoter_why: "support" } : {}) })),
  ];
  for (const a of answers) {
    const r = await store.submitResponse("cx-nps-2027q1", { answers: a, hidden: { customer_segment: a.role === "buyer" ? "smb" : "enterprise" } });
    assert.deepEqual(r.issues, []);
  }
});
after(async () => {
  await client.close();
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

test("analyze_question: all questions, one question with a filter", async () => {
  const all = await call("analyze_question", { surveyId: "cx-nps-2027q1" });
  assert.equal(all.total, 20);
  assert.equal(all.questions.find((q: any) => q.id === "nps").nps.value, 5);
  const smb = await call("analyze_question", { surveyId: "cx-nps-2027q1", questionIds: ["nps"], filters: [{ hidden: "customer_segment", op: "equals", value: "smb" }] });
  assert.equal(smb.base, 10);
  assert.equal(smb.questions[0].nps.value, 80);
  assert.ok(smb.questions[0].nps.ci[0] < 80 && smb.questions[0].nps.ci[1] > 80);
});

test("crosstab and nps_by_segment", async () => {
  const x = await call("crosstab", { surveyId: "cx-nps-2027q1", row: "nps", column: "role" });
  assert.equal(x.total, 20);
  assert.ok(x.chiSquare.p < 0.01);
  const seg = await call("nps_by_segment", { surveyId: "cx-nps-2027q1", nps: "nps", segment: "role" });
  assert.deepEqual(seg.segments.filter((s: any) => s.n).map((s: any) => s.value), [80, -70]);
  await assert.rejects(call("crosstab", { surveyId: "cx-nps-2027q1", row: "nps", column: "promoter_why" }), /no categories/);
});

test("open_text_table with search and word counts", async () => {
  const t = await call("open_text_table", { surveyId: "cx-nps-2027q1", questionId: "promoter_why", search: "price" });
  assert.equal(t.answered, 9);
  assert.equal(t.matching, 8);
  assert.equal(t.words[0].word, "support");
});

test("saved dashboards: save, list, replace, delete", async () => {
  const d = { id: "exec", name: "Exec view", filters: [{ question: "role", op: "equals", value: "buyer" }], questions: ["nps", "role"], charts: { nps: "gauge", role: "pie" }, crosstabs: [{ row: "nps", column: "role" }] };
  await call("save_dashboard", { surveyId: "cx-nps-2027q1", dashboard: d });
  assert.deepEqual(await call("list_dashboards", { surveyId: "cx-nps-2027q1" }), [d]);
  await call("save_dashboard", { surveyId: "cx-nps-2027q1", dashboard: { ...d, name: "Exec" } });
  assert.equal((await call("list_dashboards", { surveyId: "cx-nps-2027q1" }))[0].name, "Exec");
  await assert.rejects(call("save_dashboard", { surveyId: "cx-nps-2027q1", dashboard: { ...d, charts: { nps: "radar" } } }), /Invalid/);
  await call("delete_dashboard", { surveyId: "cx-nps-2027q1", dashboardId: "exec" });
  assert.deepEqual(await call("list_dashboards", { surveyId: "cx-nps-2027q1" }), []);
  const v = await call("validate_survey", { surveyId: "cx-nps-2027q1" });
  assert.deepEqual(v.errors, []);
});

test("convert_question over MCP keeps the options", async () => {
  await call("convert_question", { surveyId: "cx-nps-2027q1", questionId: "detractor_why", type: "tagbox" });
  const s = await call("get_survey", { surveyId: "cx-nps-2027q1" });
  const q = s.survey.pages.flatMap((p: any) => p.questions).find((x: any) => x.id === "detractor_why");
  assert.equal(q.type, "tagbox");
  assert.ok(q.options.length >= 4);
});

test("export_pdf writes a questionnaire, a response and a report", { skip: existsSync("C:/Program Files/Google/Chrome/Application/chrome.exe") || process.env.WEXMIRA_CHROME ? false : "no Chrome" }, async () => {
  for (const kind of ["blank", "results"]) {
    const r = await call("export_pdf", { surveyId: "cx-nps-2027q1", kind, language: "en" });
    assert.ok(r.path.endsWith(".pdf") && r.bytes > 5000);
    assert.equal(readFileSync(r.path).subarray(0, 5).toString(), "%PDF-");
  }
  const one = (await call("list_responses", { surveyId: "cx-nps-2027q1", limit: 1 }))[0];
  const r = await call("export_pdf", { surveyId: "cx-nps-2027q1", kind: "response", responseId: one.id, path: join(dir, "one.pdf") });
  assert.equal(r.path, join(dir, "one.pdf"));
  await assert.rejects(call("export_pdf", { surveyId: "cx-nps-2027q1", kind: "response" }), /responseId is needed/);
});
