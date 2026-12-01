/**
 * QA (2 Dec 2026) retest of the ranking fix, API/MCP/export level: instruction text and validation follow the
 * real "rank how many" setting, set_ranking, drafts and versions, CSV / XLSX / SAV (pyreadstat) / PDF / analyze_question
 * with top-N and full rankings (Sinhala, Tamil labels), plus the hard-coded-number sweep (maxSelect, image picker, matrix, slider).
 * Run: node --experimental-sqlite --no-warnings --test apps/web/tests/qa-ranking.test.mjs (after npm run build). SAV skips without pyreadstat.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import ExcelJS from "exceljs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { client, root, startServer } from "./qa-helpers.mjs";

let s, admin, base, mcpClient;
const tmp = mkdtempSync(join(tmpdir(), "wx-rk-"));
const havePy = spawnSync("python", ["-I", "-c", "import pyreadstat"]).status === 0;
const mcp = async (name, args) => {
  if (!mcpClient) {
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--experimental-sqlite", "--no-warnings", join(root, "packages/mcp/dist/index.js")], env: { ...process.env, WEXMIRA_DB: join(s.dir, "qa.db"), WEXMIRA_BASE_URL: base, WEXMIRA_EXPORT_DIR: tmp }, stderr: "pipe" });
    mcpClient = new Client({ name: "qa", version: "1" });
    await mcpClient.connect(transport);
  }
  const r = await mcpClient.callTool({ name, arguments: args });
  const text = r.content?.map((c) => c.text).join("") ?? "";
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { isError: !!r.isError, body };
};
const T = (name, args = {}) => admin("POST", `/api/tools/${name}`, args);
const ok = async (name, args = {}) => {
  const r = await T(name, args);
  assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body).slice(0, 500)}`);
  return r.body;
};
const post = (id, body) => fetch(`${base}/api/public/surveys/${id}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const sim = (id, answers) => ok("simulate_response", { surveyId: id, answers });
const q = async (id, qid) => (await ok("get_survey", { surveyId: id })).survey.pages.flatMap((p) => p.questions).find((x) => x.id === qid);
const items = (labels) => labels.map((label, i) => ({ id: `i${i + 1}`, label }));
const L5 = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"];
const msgs = async (id, answers) => {
  const r = await sim(id, answers);
  return Object.fromEntries((r.issues ?? []).map((i) => [i.questionId, i.message]));
};

before(async () => {
  s = await startServer({ WEXMIRA_API_KEY: "k" });
  base = s.base;
  admin = client(base);
  await admin("POST", "/api/auth/setup", { email: "a@x.com", password: "admin-pass-1" });
});
after(async () => {
  await mcpClient?.close().catch(() => {});
  await s.stop();
});

test("set_ranking: instruction follows mode / top / min; items replaced; engine validation matches", async () => {
  await ok("create_survey", { title: "Rk", id: "rk" });
  await ok("add_page", { surveyId: "rk", page: { id: "pa", questions: [{ id: "r", type: "ranking", title: "Rank", required: true, options: items(L5) }] } });
  const a = await mcp("set_ranking", { surveyId: "rk", questionId: "r" });
  assert.equal(a.isError, false, JSON.stringify(a.body));
  assert.match(JSON.stringify(a.body), /Put all 5 items in order/);
  const b = await mcp("set_ranking", { surveyId: "rk", questionId: "r", mode: "top", top: 3 });
  assert.match(JSON.stringify(b.body), /top 3/);
  const c = await mcp("set_ranking", { surveyId: "rk", questionId: "r", mode: "top", top: 4, min: 2 });
  assert.match(JSON.stringify(c.body), /2 to 4/);
  const d = await mcp("set_ranking", { surveyId: "rk", questionId: "r", mode: "top", top: 4, min: 1 });
  assert.match(JSON.stringify(d.body), /up to 4/);
  const big = await mcp("set_ranking", { surveyId: "rk", questionId: "r", mode: "top", top: 9 });
  console.log("top 9 of 5 ->", big.isError, JSON.stringify(big.body).slice(0, 300));
  const bad = await mcp("set_ranking", { surveyId: "rk", questionId: "r", mode: "top", top: 2, min: 4 });
  console.log("min 4 > top 2 ->", bad.isError, JSON.stringify(bad.body).slice(0, 300));
  await ok("add_question", { surveyId: "rk", pageId: "pa", question: { id: "sc", type: "single_choice", title: "x", options: items(["a", "b"]) } });
  assert.equal((await mcp("set_ranking", { surveyId: "rk", questionId: "sc", mode: "top" })).isError, true);
  await mcp("set_ranking", { surveyId: "rk", questionId: "r", mode: "all", items: items(["සිංහල", "தமிழ்", "English"]) });
  const rq = await q("rk", "r");
  assert.equal(rq.options.length, 3);
  assert.equal(rq.rankTop, undefined, "all mode clears rankTop");
  const m = await msgs("rk", { r: ["i1", "i2"] });
  console.log("partial in all mode:", m.r);
  assert.ok(m.r && /3/.test(m.r), "message names the real number (3)");
});

test("validation by top/min (exact counts, duplicates, unknown ids) through simulate and the public API", async () => {
  await ok("create_survey", { title: "V", id: "v" });
  await ok("add_page", { surveyId: "v", page: { id: "pa", questions: [
    { id: "t2", type: "ranking", title: "Exactly 2 of 5", required: true, rankMode: "top", rankTop: 2, options: items(L5) },
    { id: "t24", type: "ranking", title: "2..4 of 5", rankMode: "top", rankTop: 4, rankMin: 2, options: items(L5) },
    { id: "all", type: "ranking", title: "All", options: items(L5) },
  ] } });
  await ok("publish_survey", { surveyId: "v" });
  const m1 = await msgs("v", { t2: ["i1"] });
  console.log("t2 with 1:", m1.t2);
  assert.ok(m1.t2 && /2/.test(m1.t2));
  assert.deepEqual(await msgs("v", { t2: ["i1", "i2"] }), {});
  assert.ok((await msgs("v", { t2: ["i1", "i2", "i3"] })).t2, "3 items in top-2 refused");
  const dup = await msgs("v", { t2: ["i1", "i1"] });
  console.log("duplicate:", dup.t2);
  assert.ok(dup.t2, "duplicate ids refused");
  assert.ok((await msgs("v", { t2: ["i1", "zzz"] })).t2, "unknown id refused");
  const mm = await msgs("v", { t2: ["i1", "i2"], t24: ["i1"] });
  console.log("t24 with 1:", mm.t24);
  assert.ok(mm.t24 && /2/.test(mm.t24) && /4/.test(mm.t24));
  assert.deepEqual(await msgs("v", { t2: ["i1", "i2"], t24: ["i5", "i4", "i3", "i2"] }), {});
  assert.ok((await msgs("v", { t2: ["i1", "i2"], t24: ["i1", "i2", "i3", "i4", "i5"] })).t24, "5 > max 4");
  const ma = await msgs("v", { t2: ["i1", "i2"], all: ["i1", "i2"] });
  console.log("all with 2 of 5:", ma.all);
  assert.ok(ma.all && /5/.test(ma.all));
  assert.ok((await msgs("v", {})).t2, "required empty refused");
  const r = await post("v", { answers: { t2: ["i1"] } });
  assert.equal(r.status, 422, await r.text());
  const good = await post("v", { answers: { t2: ["i2", "i1"], t24: ["i3", "i1", "i5"] } });
  assert.ok(good.status < 300, await good.text());
});

test("authoring validation: rankTop above the item count, rankMin above rankTop", async () => {
  await ok("create_survey", { title: "A", id: "au" });
  const r1 = await T("add_page", { surveyId: "au", page: { id: "pa", questions: [{ id: "x", type: "ranking", title: "x", rankMode: "top", rankTop: 9, options: items(L5) }] } });
  console.log("rankTop 9/5 add:", r1.status, JSON.stringify(r1.body).slice(0, 250));
  const pub = await T("publish_survey", { surveyId: "au" });
  console.log("publish rankTop 9/5:", pub.status, JSON.stringify(pub.body).slice(0, 250));
  assert.ok(pub.status >= 400 || pub.body?.ok === false, "publishing a ranking whose top N exceeds the items must be refused");
  await T("update_question", { surveyId: "au", questionId: "x", patch: { rankTop: 3, rankMin: 4 } });
  const pub2 = await T("publish_survey", { surveyId: "au" });
  console.log("publish rankMin 4 > rankTop 3:", pub2.status, JSON.stringify(pub2.body).slice(0, 250));
  assert.ok(pub2.status >= 400 || pub2.body?.ok === false, "rankMin > rankTop refused at publish");
  await T("update_question", { surveyId: "au", questionId: "x", patch: { rankTop: 3, rankMin: null } });
  const r3 = await mcp("set_ranking", { surveyId: "au", questionId: "x", items: items(["a", "b"]) });
  const rq = await q("au", "x");
  console.log("shrink to 2 items with top 3 ->", r3.isError, JSON.stringify(r3.body).slice(0, 250), "| now", rq.rankMode, rq.rankTop, rq.rankMin, rq.options.length);
});

test("drafts and versions keep their own ranking settings", async () => {
  await ok("create_survey", { title: "Ver", id: "ver" });
  await ok("add_page", { surveyId: "ver", page: { id: "pa", questions: [{ id: "r", type: "ranking", title: "R", required: true, options: items(L5) }] } });
  await ok("publish_survey", { surveyId: "ver" });
  await mcp("set_ranking", { surveyId: "ver", questionId: "r", mode: "top", top: 2 });
  const bad = await post("ver", { answers: { r: ["i1", "i2"] } });
  assert.equal(bad.status, 422, "published v1 still demands all 5 while the draft says top 2");
  await ok("publish_survey", { surveyId: "ver" });
  const ok2 = await post("ver", { answers: { r: ["i1", "i2"] } });
  assert.ok(ok2.status < 300, `v2 accepts top 2 (${ok2.status})`);
  const vs = await ok("list_versions", { surveyId: "ver" });
  console.log("versions", JSON.stringify(vs).slice(0, 300));
  const list = vs.versions ?? vs;
  const first = Math.min(...list.map((x) => x.version ?? x.number));
  await ok("restore_version", { surveyId: "ver", version: first, target: "live" });
  const back = await post("ver", { answers: { r: ["i1", "i2"] } });
  assert.equal(back.status, 422, "after switching live back to v1, top-2 is refused again");
  const to2 = await post("ver", { answers: { r: ["i1", "i2", "i3", "i4", "i5"] } });
  assert.ok(to2.status < 300, "v1 accepts the full ranking");
  await ok("restore_version", { surveyId: "ver", version: 2, target: "live" });
  assert.ok((await post("ver", { answers: { r: ["i2", "i1"] } })).status < 300, "v2 live again");
});

test("exports: CSV, XLSX, SAV, analyze_question and PDF for top-3 and full rankings with Sinhala/Tamil labels", async () => {
  await ok("create_survey", { title: "Ex", id: "ex" });
  const lab = ["සිංහල", "தமிழ்", "English", "Four, \"q\"", "Five"];
  await ok("add_page", { surveyId: "ex", page: { id: "pa", questions: [
    { id: "full", type: "ranking", title: "Full", options: items(lab) },
    { id: "top", type: "ranking", title: "Top", rankMode: "top", rankTop: 3, rankMin: 1, options: items(lab) },
  ] } });
  await ok("publish_survey", { surveyId: "ex" });
  const data = [
    { full: ["i1", "i2", "i3", "i4", "i5"], top: ["i1", "i2", "i3"] },
    { full: ["i5", "i4", "i3", "i2", "i1"], top: ["i5"] },
    { full: ["i2", "i1", "i3", "i4", "i5"], top: ["i2", "i5"] },
    { full: ["i1", "i2", "i3", "i4", "i5"], top: ["i1", "i3", "i2"] },
  ];
  for (const a of data) {
    const r = await post("ex", { answers: a });
    assert.ok(r.status < 300, await r.text());
  }
  const exp = (f, extra = "") => admin("GET", `/api/surveys/ex/export?format=${f}&status=complete${extra}`);
  const csvR = await exp("csv");
  assert.equal(csvR.status, 200);
  console.log("CSV:\n" + csvR.body.toString("utf8").split(/\r?\n/).slice(0, 5).join("\n"));
  const csvL = (await exp("csv", "&labels=1&header=labels")).body.toString("utf8");
  console.log("CSV labels:\n" + csvL.split(/\r?\n/).slice(0, 5).join("\n"));
  assert.ok(csvL.includes("සිංහල") && csvL.includes("தமிழ்"));
  assert.ok(csvL.includes("rank of Four, \"\"q\"\""), "header quoting");
  const x = await exp("xlsx");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(x.body);
  const ws = wb.worksheets[0];
  const rows = [];
  ws.eachRow((r) => rows.push(r.values.slice(1)));
  console.log("XLSX sheets", wb.worksheets.map((w) => w.name), "\n" + rows.map((r) => r.join(" | ")).join("\n"));
  assert.equal(rows.length, 5);
  assert.ok(!JSON.stringify(rows).match(/undefined|NaN/), "no undefined/NaN in xlsx");
  if (havePy) {
    const sav = await exp("sav");
    assert.equal(sav.status, 200);
    writeFileSync(join(tmp, "ex.sav"), sav.body);
    const r = spawnSync("python", ["-I", join(root, "qa/read_exports.py"), join(tmp, "ex.sav")], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    console.log("SAV columns", j.columns.join(","), "\nlabels", JSON.stringify(j.labels), "\nvalueLabels", JSON.stringify(j.valueLabels).slice(0, 500), "\nrows", JSON.stringify(j.firstRows));
    assert.equal(j.rows, 4);
  }
  const an = await mcp("analyze_question", { surveyId: "ex", questionId: "top" });
  console.log("analyze top:", JSON.stringify(an.body).slice(0, 900));
  const anf = await mcp("analyze_question", { surveyId: "ex", questionId: "full" });
  console.log("analyze full:", JSON.stringify(anf.body).slice(0, 900));
  for (const kind of ["results", "blank"]) {
    const path = join(tmp, `ex-${kind}.pdf`);
    const m = await mcp("export_pdf", { surveyId: "ex", kind, path });
    assert.equal(m.isError, false, JSON.stringify(m.body).slice(0, 300));
    assert.equal(readFileSync(m.body.path ?? path).subarray(0, 5).toString(), "%PDF-");
  }
});

test("hard-coded-number sweep: maxSelect/minSelect, image picker, slider, rating", async () => {
  await ok("create_survey", { title: "Sw", id: "sw" });
  const img = (n) => Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, label: `Pic ${i + 1}`, imageUrl: "https://example.com/p.png" }));
  await ok("add_page", { surveyId: "sw", page: { id: "pa", questions: [
    { id: "m2", type: "multiple_choice", title: "Up to 2", maxSelect: 2, options: items(L5) },
    { id: "m47", type: "multiple_choice", title: "Min 4 max 5", minSelect: 4, maxSelect: 5, options: items(["a", "b", "c", "d", "e", "f", "g"]) },
    { id: "ip", type: "image_picker", title: "Pics", multiple: true, maxSelect: 3, options: img(5) },
    { id: "sl", type: "slider", title: "Slider", min: 10, max: 50, step: 5 },
    { id: "rt", type: "rating", title: "Rate", max: 7 },
    { id: "mx", type: "matrix", title: "Matrix", rows: items(["R1", "R2", "R3", "R4"]), columns: [{ id: "c1", label: "A", value: 1 }, { id: "c2", label: "B", value: 2 }] },
  ] } });
  const m = await msgs("sw", { m2: ["i1", "i2", "i3"] });
  console.log("maxSelect 2 with 3:", m.m2);
  assert.ok(m.m2 && /2/.test(m.m2));
  const m2 = await msgs("sw", { m47: ["i1", "i2"] });
  console.log("minSelect 4 with 2:", m2.m47);
  assert.ok(m2.m47 && /4/.test(m2.m47));
  const m3 = await msgs("sw", { m47: ["i1", "i2", "i3", "i4", "i5", "i6"] });
  console.log("maxSelect 5 with 6:", m3.m47);
  assert.ok(m3.m47 && /5/.test(m3.m47));
  const i4 = await msgs("sw", { ip: ["p1", "p2", "p3", "p4"] });
  console.log("image picker max 3 with 4:", i4.ip);
  assert.ok(i4.ip && /3/.test(i4.ip));
  const s1 = await msgs("sw", { sl: 12 });
  console.log("slider off-step 12:", s1.sl);
  const s2 = await msgs("sw", { sl: 55 });
  console.log("slider 55 > 50:", s2.sl);
  assert.ok(s2.sl && /50/.test(s2.sl));
  const r1 = await msgs("sw", { rt: 8 });
  console.log("rating 8 of 7:", r1.rt);
  assert.ok(r1.rt && /7/.test(r1.rt));
  console.log("matrix partial:", JSON.stringify(await msgs("sw", { mx: { R1: "c1" } })));
});
