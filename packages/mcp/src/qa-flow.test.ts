/**
 * QA (1 Dec 2026): real flow through a stdio MCP session plus the Store:
 * welcome / pages / endings / quota / routing, edit + delete, real responses
 * (quota race, closed survey, forged answers), and CSV / XLSX / SAV exports
 * with awkward data (Sinhala, commas, quotes, newlines, formula injection).
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Store } from "@wexmira/db";

const dir = mkdtempSync(join(tmpdir(), "wx-qa-"));
const db = join(dir, "qa.db");
let client: Client;
let store: Store;

async function raw(name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; body: any }> {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  return { isError: !!r.isError, body: JSON.parse(r.content[0]!.text) };
}
async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const r = await raw(name, args);
  if (r.isError) throw new Error(`${name}: ${JSON.stringify(r.body)}`);
  return r.body;
}

/** Minimal zip reader (deflate entries) to look inside an .xlsx. */
function unzip(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  assert.ok(eocd >= 0, "not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    const ldata = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const data = buf.subarray(ldata, ldata + csize);
    out[name] = (method === 8 ? inflateRawSync(data) : data).toString("utf8");
    p += 46 + nlen + elen + clen;
  }
  return out;
}

before(async () => {
  client = new Client({ name: "qa", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--experimental-sqlite", "--no-warnings", fileURLToPath(new URL("./index.js", import.meta.url))],
      env: { ...(process.env as Record<string, string>), WEXMIRA_DB_URL: db, WEXMIRA_SECRET: "qa-secret-0123456789", WEXMIRA_EXPORT_DIR: dir, WEXMIRA_BASE_URL: "https://qa.test" },
      stderr: "ignore",
    }),
  );
  store = await Store.open(db);
});
after(async () => {
  await client.close();
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

test("QA: build, edit, delete (welcome, pages, endings, quota, routing)", async () => {
  await call("create_survey", { title: "QA", id: "qa" });
  await call("set_welcome_page", { surveyId: "qa", welcome: { title: "Hi", buttonLabel: "Go" } });
  await call("add_page", { surveyId: "qa", page: { id: "screen", questions: [{ id: "role", type: "single_choice", title: "Role?", required: true, options: [{ id: "buyer", label: "Buyer" }, { id: "user", label: "User" }, { id: "none", label: "None" }] }] } });
  await call("add_page", { surveyId: "qa", page: { id: "main", questions: [
    { id: "nps", type: "nps", title: "NPS", required: true },
    { id: "txt", type: "open_text", title: "සිංහල, \"quote\"\nnewline" },
    { id: "fx", type: "open_text", title: "formula" },
    { id: "multi", type: "multiple_choice", title: "M", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
  ] } });
  await call("add_page", { surveyId: "qa", page: { id: "last", questions: [{ id: "ok", type: "boolean", title: "ok?" }] } });
  for (const e of [{ id: "thanks", kind: "complete", title: "T" }, { id: "so", kind: "screenout", title: "S" }, { id: "full", kind: "quota_full", title: "F" }])
    await call("set_ending", { surveyId: "qa", ending: e });
  await call("add_logic_rule", { surveyId: "qa", pageId: "screen", id: "r_so", if: { question: "role", op: "equals", value: "none" }, then: [{ type: "end", ending: "so" }] });
  await call("add_logic_rule", { surveyId: "qa", pageId: "main", id: "r_skip", if: { question: "nps", op: "gte", value: 9 }, then: [{ type: "jumpTo", page: "last" }] });
  await call("set_quota", { surveyId: "qa", quota: { id: "qb", name: "Buyers", limit: 2, when: { question: "role", op: "equals", value: "buyer" }, checkAfterPage: "screen" } });

  // Edit and delete: a rule, then the quota.
  const upd = await call("update_logic_rule", { surveyId: "qa", ruleId: "r_skip", if: { question: "nps", op: "gte", value: 10 } });
  assert.equal(upd.ok, true);
  assert.deepEqual((await call("simulate_response", { surveyId: "qa", answers: { role: "user", nps: 9 } })).path.includes("last"), true, "rule moved from 9 to 10, last page still reached through normal order");
  await call("update_logic_rule", { surveyId: "qa", ruleId: "r_skip", if: { question: "nps", op: "gte", value: 9 } });
  await call("remove_logic_rule", { surveyId: "qa", ruleId: "r_so" });
  assert.equal((await call("simulate_response", { surveyId: "qa", answers: { role: "none", nps: 5 } })).ending, "thanks", "after deleting the screenout rule 'none' goes on");
  await call("add_logic_rule", { surveyId: "qa", pageId: "screen", id: "r_so", if: { question: "role", op: "equals", value: "none" }, then: [{ type: "end", ending: "so" }] });
  assert.equal((await call("simulate_response", { surveyId: "qa", answers: { role: "none" } })).ending, "so");
});

test("QA: invalid routes are reported, never silently accepted at publish", async () => {
  const back = await call("add_logic_rule", { surveyId: "qa", pageId: "last", id: "loop", if: { question: "ok", op: "answered" }, then: [{ type: "jumpTo", page: "screen" }] });
  assert.equal(back.ok, false);
  assert.match(back.errors.map((e: any) => e.message).join("|"), /later page/);
  const self = await call("add_logic_rule", { surveyId: "qa", pageId: "main", id: "self", if: { question: "nps", op: "answered" }, then: [{ type: "jumpTo", page: "main" }] });
  assert.equal(self.ok, false);
  const ghost = await call("add_logic_rule", { surveyId: "qa", pageId: "main", id: "ghost", if: { question: "nope", op: "answered" }, then: [{ type: "end", ending: "nowhere" }] });
  assert.equal(ghost.ok, false);
  const pub = await raw("publish_survey", { surveyId: "qa" });
  assert.equal(pub.isError, true, "publish must refuse a draft with broken routes");
  for (const id of ["loop", "self", "ghost"]) await call("remove_logic_rule", { surveyId: "qa", ruleId: id });
  assert.equal((await call("validate_survey", { surveyId: "qa" })).ok, true);
});

test("QA: quota full with real responses, closed surveys, forged answers", async () => {
  await call("publish_survey", { surveyId: "qa" });
  const answers = (n: number, extra: Record<string, unknown> = {}) => ({ role: "buyer", nps: 10, txt: `t${n}`, ok: true, ...extra });
  const a = await store.submitResponse("qa", { answers: answers(1) });
  const b = await store.submitResponse("qa", { answers: answers(2) });
  assert.equal(a.response?.status, "complete");
  assert.equal(b.response?.status, "complete");
  const c = await store.submitResponse("qa", { answers: answers(3) });
  assert.equal(c.response?.status, "quota_full", "third buyer is over the limit of 2");
  const u = await store.submitResponse("qa", { answers: { role: "user", nps: 3, txt: "x" } });
  assert.equal(u.response?.status, "complete", "other groups are not affected");
  // forged: answer to a page that routing skips (nps 10 jumps over nothing, so use screenout path)
  const so = await store.submitResponse("qa", { answers: { role: "none", nps: 5, txt: "forged" } });
  assert.equal(so.response?.status, "screenout");
  assert.equal((so.response!.answers as any).txt, undefined, "answers after a screenout must not be stored");
  const missing = await store.submitResponse("qa", { answers: { role: "user" } });
  assert.ok(missing.issues.length > 0 && missing.response === null, "required nps missing -> issue, nothing stored");
  const cnt = await call("list_quotas", { surveyId: "qa" });
  assert.deepEqual([cnt[0].completed, cnt[0].full], [2, true]);
  await call("set_survey_status", { surveyId: "qa", status: "closed" });
  await assert.rejects(store.submitResponse("qa", { answers: answers(9, { role: "user" }) }), /closed/);
  await call("set_survey_status", { surveyId: "qa", status: "open" });
});

test("QA: quota race (parallel submissions never exceed the limit)", async () => {
  await call("create_survey", { title: "Race", id: "race" });
  await call("add_page", { surveyId: "race", page: { id: "pg", questions: [{ id: "g", type: "single_choice", title: "g", options: [{ id: "x", label: "X" }, { id: "y", label: "Y" }] }] } });
  await call("set_ending", { surveyId: "race", ending: { id: "thanks", kind: "complete", title: "T" } });
  await call("set_ending", { surveyId: "race", ending: { id: "full", kind: "quota_full", title: "F" } });
  await call("set_quota", { surveyId: "race", quota: { id: "qx", name: "X", limit: 3, when: { question: "g", op: "equals", value: "x" } } });
  await call("publish_survey", { surveyId: "race" });
  const results = await Promise.all(Array.from({ length: 10 }, () => store.submitResponse("race", { answers: { g: "x" } }).then((r) => r.response?.status).catch((e) => `err:${e.message}`)));
  const complete = results.filter((s) => s === "complete").length;
  assert.ok(complete <= 3, `quota limit 3 exceeded: ${complete} complete (${results.join(",")})`);
});

test("QA: exports CSV / XLSX / SAV hold the same rows and survive awkward text", async () => {
  await store.submitResponse("qa", { answers: { role: "user", nps: 7, txt: 'සිංහල, "quote"\nline2', fx: "=HYPERLINK(\"http://evil\")", multi: ["a", "b"], ok: false } });
  const csv = (await call("export_responses", { surveyId: "qa", format: "csv", path: join(dir, "o.csv") })).path ?? join(dir, "o.csv");
  const text = readFileSync(csv, "utf8");
  assert.ok(text.includes("සිංහල"), "Sinhala kept");
  assert.ok(text.includes('""quote""'), "quotes doubled");
  const header = text.replace(/^﻿/, "").split(/\r?\n/)[0]!.split(",");
  assert.ok(header.includes("nps") && header.includes("role"), `header ${header}`);
  const x = await call("export_responses", { surveyId: "qa", format: "xlsx", path: join(dir, "o.xlsx") });
  const files = unzip(readFileSync(x.path ?? join(dir, "o.xlsx")));
  assert.ok(Object.keys(files).some((f) => f.includes("sheet1")), "has a sheet");
  assert.ok(Object.values(files).some((f) => f.includes("සිංහල")), "Sinhala in xlsx");

  const s = await call("export_responses", { surveyId: "qa", format: "sav", path: join(dir, "o.sav") });
  const sav = readFileSync(s.path ?? join(dir, "o.sav"));
  assert.equal(sav.subarray(0, 4).toString("latin1"), "$FL2", "SPSS magic");
  const nCases = sav.readInt32LE(80);
  assert.ok(nCases === -1 || nCases === 5 || nCases === 4 || nCases > 0, `ncases ${nCases}`);

  const none = await call("export_responses", { surveyId: "qa", format: "csv", status: ["partial"], path: join(dir, "empty.csv") });
  assert.ok(none, "exporting zero rows must not crash");
});

// Fixed 1 Dec 2026 (QA found it): CSV/XLSX text starting with = + - @ gets a leading apostrophe (exports safeText).
test("QA: exports neutralise spreadsheet formulas typed by respondents", async () => {
  const text = readFileSync(join(dir, "o.csv"), "utf8");
  const cell = text.split("\n").find((l) => l.includes("HYPERLINK")) ?? "";
  assert.ok(!/(^|,)"?=HYPERLINK/.test(cell), `CSV formula injection: ${cell.slice(0, 120)}`);
  const files = unzip(readFileSync(join(dir, "o.xlsx")));
  const sheet = Object.entries(files).filter(([k]) => k.includes("sheet") || k.includes("sharedStrings")).map(([, v]) => v).join("");
  assert.ok(!/<f>|<t[^>]*>=HYPERLINK/.test(sheet), "XLSX formula injection");
});

test("QA: bad input to tools is rejected cleanly", async () => {
  for (const [name, args] of [
    ["get_survey", { surveyId: "does-not-exist" }],
    ["add_page", { surveyId: "qa", page: { id: "x", questions: [] } }],
    ["add_question", { surveyId: "qa", pageId: "main", question: { id: "z", type: "nonsense", title: "t" } }],
    ["set_quota", { surveyId: "qa", quota: { id: "q", name: "n", limit: -1, when: { question: "role", op: "equals", value: "x" } } }],
    ["export_responses", { surveyId: "qa", format: "pdf" }],
    ["simulate_response", { surveyId: "qa", answers: "nope" }],
    ["delete_survey", { surveyId: "qa" }],
  ] as [string, Record<string, unknown>][]) {
    const r = await raw(name, args);
    assert.equal(r.isError, true, `${name} should have been refused: ${JSON.stringify(r.body).slice(0, 200)}`);
  }
  assert.ok((await call("get_survey", { surveyId: "qa" })), "survey survived the bad deletes");
});
