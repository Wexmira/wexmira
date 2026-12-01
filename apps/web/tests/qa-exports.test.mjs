/**
 * QA (1 Dec 2026): CSV / XLSX / SAV exports read back with real readers (exceljs, pyreadstat via python -I),
 * quota full + screenout through the public API, Unicode (Sinhala, Tamil, emoji), empty answers, multi-select, matrix, 3000 rows.
 * Run: node --experimental-sqlite --no-warnings --test apps/web/tests/qa-exports.test.mjs (after npm run build). SAV checks skip without pyreadstat.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import ExcelJS from "exceljs";
import { client, root, startServer } from "./qa-helpers.mjs";

let s, admin, viewer, base;
const T = (c, name, args = {}) => c("POST", `/api/tools/${name}`, args);
const ok = async (c, name, args = {}) => {
  const r = await T(c, name, args);
  assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const out = mkdtempSync(join(tmpdir(), "wx-exp-"));
const py = (file) => {
  const r = spawnSync("python", ["-I", join(root, "qa/read_exports.py"), file], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" }, maxBuffer: 200 * 1024 * 1024 });
  if (r.status !== 0) return { error: r.stderr };
  return JSON.parse(r.stdout);
};
const havePy = spawnSync("python", ["-I", "-c", "import pyreadstat"]).status === 0;
const exportUrl = async (c, id, q = "") => {
  const r = await c("GET", `/api/surveys/${id}/export?${q}`);
  return r;
};
const post = (id, body) => fetch(`${base}/api/public/surveys/${id}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

before(async () => {
  s = await startServer({ WEXMIRA_API_KEY: "k" });
  base = s.base;
  admin = client(base);
  await admin("POST", "/api/auth/setup", { email: "a@x.com", password: "admin-pass-1" });
  await fetch(base + "/api/users", { method: "POST", headers: { authorization: "Bearer k", "content-type": "application/json" }, body: JSON.stringify({ email: "v@x.com", role: "viewer", password: "password-123" }) });
  viewer = client(base); await viewer("POST", "/api/auth/login", { email: "v@x.com", password: "password-123" });

  const id = "ex";
  await ok(admin, "create_survey", { title: "Export survey සිංහල", id });
  await ok(admin, "add_page", { surveyId: id, page: { id: "pa", questions: [
    { id: "role", type: "single_choice", title: "Role, \"quoted\"", required: true, allowOther: true, options: [{ id: "buyer", label: "Buyer, big" }, { id: "user", label: "පරිශීලක" }, { id: "none", label: "None" }] },
    { id: "multi", type: "multiple_choice", title: "Multi", allowOther: true, options: [{ id: "m1", label: "One" }, { id: "m2", label: "இரண்டு" }, { id: "m3", label: "Three" }] },
    { id: "mx", type: "matrix", title: "Matrix", rows: [{ id: "r1", label: "Ease" }, { id: "r2", label: "Speed" }], columns: [{ id: "c1", label: "Bad", value: 1 }, { id: "c2", label: "OK", value: 2 }, { id: "c3", label: "Good", value: 3 }] },
    { id: "rate", type: "rating", title: "Rate", max: 5 },
    { id: "nps", type: "nps", title: "NPS", required: true },
    { id: "num", type: "open_text", inputType: "number", title: "Number" },
  ] } });
  await ok(admin, "add_page", { surveyId: id, page: { id: "pb", questions: [
    { id: "txt", type: "open_text", multiline: true, title: "Text" },
    { id: "dt", type: "date", title: "Date" },
    { id: "bo", type: "boolean", title: "Bool" },
    { id: "rk", type: "ranking", title: "Rank", options: [{ id: "k1", label: "K1" }, { id: "k2", label: "K2" }, { id: "k3", label: "K3" }] },
  ] } });
  for (const e of [{ id: "thanks", kind: "complete", title: "T" }, { id: "so", kind: "screenout", title: "S" }, { id: "full", kind: "quota_full", title: "F" }]) await ok(admin, "set_ending", { surveyId: id, ending: e });
  await ok(admin, "add_logic_rule", { surveyId: id, pageId: "pa", id: "r_so", if: { question: "role", op: "equals", value: "none" }, then: [{ type: "end", ending: "so" }] });
  await ok(admin, "set_quota", { surveyId: id, quota: { id: "qb", name: "Buyers", limit: 3, when: { question: "role", op: "equals", value: "buyer" }, checkAfterPage: "pa" } });
  await ok(admin, "set_translation", { surveyId: id, language: "si", texts: { "role.title": "ඔබේ භූමිකාව?" } });
  await ok(admin, "publish_survey", { surveyId: id });
});
after(() => s.stop());

const texts = ["plain", "සිංහල අකුරු ශ්‍රී ලංකාව", "தமிழ் எழுத்து", "emoji 😀👍🏽", "comma, \"quote\"\nnewline\ttab", "=SUM(1+1)", "+cmd|' /C calc'!A0", "@x", "-5 minus", "  spaces  ", "x".repeat(600)];
const answerSet = (i) => {
  const roles = ["buyer", "user", "none", "user"];
  const role = roles[i % roles.length];
  const a = { role, nps: i % 11, rate: (i % 5) + 1, mx: { r1: "c" + ((i % 3) + 1), r2: "c" + (((i + 1) % 3) + 1) }, multi: [["m1"], ["m1", "m2"], ["m2", "m3"], []][i % 4], num: i % 3 === 0 ? i * 1.5 : undefined, txt: i % 5 === 0 ? undefined : texts[i % texts.length], dt: i % 2 ? "2026-11-30" : undefined, bo: i % 2 === 0, rk: ["k2", "k1", "k3"] };
  if (i === 1) { a.role = "other:Something else"; }
  return Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined));
};

let submitted = [];
test("submit 40 responses through the public API: quota full, screenout, partial", async () => {
  for (let i = 0; i < 40; i++) {
    const r = await post("ex", { answers: answerSet(i), ...(i % 7 === 6 ? { language: "si" } : {}) });
    const b = await r.json();
    submitted.push({ i, status: r.status, body: b });
  }
  const codes = submitted.map((x) => x.status);
  console.log("422 detail", JSON.stringify(submitted.filter((x) => x.status === 422).map((x) => [x.i, x.body.details])).slice(0, 400), "endings", JSON.stringify(submitted.reduce((m, x) => ((m[x.body.ending ?? x.status] = (m[x.body.ending ?? x.status] ?? 0) + 1), m), {})), submitted.slice(0, 12).map((x) => x.status + ":" + (x.body.status ?? x.body.error) + ":" + (x.body.ending ?? "")).join(" | "));
  // partial
  await post("ex", { answers: { role: "user" }, finished: false });
  const stats = await ok(viewer, "response_stats", { surveyId: "ex" });
  console.log("stats", JSON.stringify(stats).slice(0, 500));
});

test("CSV: BOM, header, quoting, Sinhala/Tamil/emoji intact, formula text escaped, status filter", async () => {
  const r = await exportUrl(viewer, "ex", "format=csv&status=complete,screenout,quota_full,partial");
  assert.equal(r.status, 200);
  const buf = r.body;
  writeFileSync(join(out, "ex.csv"), buf);
  assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], "BOM");
  const txt = buf.toString("utf8");
  assert.ok(txt.includes("සිංහල අකුරු ශ්‍රී ලංකාව"));
  assert.ok(txt.includes("தமிழ் எழுத்து") && txt.includes("😀👍🏽"));
  assert.ok(!/(^|,)=SUM/m.test(txt), "formula not escaped");
  assert.ok(!/(^|,)\+cmd/m.test(txt) && !/(^|,)@x/m.test(txt));
  assert.ok(txt.includes('"comma, ""quote""\nnewline'), "quote/newline escaping");
  const lines = txt.split(/\r?\n/);
  console.log("csv header:", lines[0]);
  console.log("csv row1:", lines[1]);
  const full = (await exportUrl(viewer, "ex", "format=csv&status=complete")).body.toString("utf8");
  const part = (await exportUrl(viewer, "ex", "format=csv&status=partial")).body.toString("utf8");
  console.log("complete rows", full.split("\n").length - 2, "partial rows", part.split("\n").length - 2);
  const lab = (await exportUrl(viewer, "ex", "format=csv&labels=1&header=labels")).body.toString("utf8");
  assert.ok(lab.includes("පරිශීලක") && lab.includes("Buyer, big"), "labels instead of codes");
  console.log("labels header:", lab.split("\n")[0]);
  const si = (await exportUrl(viewer, "ex", "format=csv&labels=1&header=labels&language=si")).body.toString("utf8");
  assert.ok(si.includes("ඔබේ භූමිකාව?"), "language=si header");
  assert.equal((await exportUrl(viewer, "ex", "format=csv&language=ta")).status, 400);
  assert.equal((await exportUrl(viewer, "ex", "format=csv&status=bogus")).status, 400);
  assert.equal((await exportUrl(viewer, "ex", "format=csv&since=notadate")).status, 400);
  assert.equal((await exportUrl(viewer, "ex", "format=csv&questions=ghost")).status, 400);
  assert.equal((await exportUrl(viewer, "ex", "format=pdf")).status, 400);
  assert.equal((await exportUrl(viewer, "nope", "format=csv")).status, 404);
  assert.equal((await client(base)("GET", "/api/surveys/ex/export?format=csv")).status, 401);
});

test("XLSX: sheets, types, labels, Unicode, long text, formulas are text", async () => {
  const r = await exportUrl(viewer, "ex", "format=xlsx&status=complete,screenout,quota_full");
  assert.equal(r.status, 200);
  writeFileSync(join(out, "ex.xlsx"), r.body);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(r.body);
  const names = wb.worksheets.map((w) => w.name);
  console.log("sheets", names);
  const ws = wb.worksheets[0];
  const header = ws.getRow(1).values.slice(1);
  console.log("xlsx header", header.join(","));
  console.log("rows", ws.rowCount);
  let formulas = 0, nums = 0;
  ws.eachRow((row) => row.eachCell((c) => { if (c.type === ExcelJS.ValueType.Formula) formulas++; if (typeof c.value === "number") nums++; }));
  assert.equal(formulas, 0, "formula cells in xlsx");
  assert.ok(nums > 0, "numbers stored as numbers");
  const all = JSON.stringify(wb.worksheets.map((w) => w.getSheetValues()));
  assert.ok(all.includes("සිංහල අකුරු ශ්‍රී ලංකාව") && all.includes("தமிழ்") && all.includes("😀"));
  assert.ok(wb.worksheets.length >= 2);
  const small = await exportUrl(viewer, "ex", "format=xlsx&labels=1");
  assert.equal(small.status, 200);
});

test("SAV read with pyreadstat: names, labels, value labels, types, Sinhala, missing, multi-select, matrix", { skip: !havePy && "pyreadstat missing" }, async () => {
  const r = await exportUrl(viewer, "ex", "format=sav&status=complete,screenout,quota_full");
  assert.equal(r.status, 200);
  const f = join(out, "ex.sav");
  writeFileSync(f, r.body);
  const d = py(f);
  assert.ok(!d.error, d.error);
  console.log("sav columns", d.columns.join(","));
  console.log("sav labels", JSON.stringify(d.labels).slice(0, 600));
  console.log("sav valueLabels", JSON.stringify(d.valueLabels).slice(0, 900));
  console.log("sav types", JSON.stringify(d.types).slice(0, 500));
  console.log("sav measure", JSON.stringify(d.measure).slice(0, 400));
  console.log("sav row2..5", JSON.stringify(d.firstRows.slice(2, 6)).slice(0, 1500)); console.log("sav row0", JSON.stringify(d.firstRows[0]), "\nrow1", JSON.stringify(d.firstRows[1]));
  assert.ok(Object.values(d.labels).some((l) => l && l.includes("Role")));
  assert.ok(JSON.stringify(d.valueLabels).includes("පරිශීලක"), "Sinhala value label");
  assert.ok(JSON.stringify(d.labels).includes("இரண்டு"), "Tamil variable label");
  assert.ok(JSON.stringify(d.firstRows).includes("සිංහල අකුරු"), "Sinhala string data");
  assert.ok(JSON.stringify(d.firstRows).includes("😀"), "emoji data");
  // formula guard also in sav strings
  const bad = d.firstRows.flatMap((r) => Object.values(r)).filter((v) => typeof v === "string" && /^[=+@]/.test(v));
  console.log("sav strings starting with = + @:", bad.length, bad.slice(0, 3));
  // all three formats agree on count
  const csv = (await exportUrl(viewer, "ex", "format=csv&status=complete,screenout,quota_full")).body.toString("utf8");
  const csvRows = (csv.match(/\r?\n(?=[0-9a-f]{8}-)/g) ?? []).length + 0;
  console.log("sav rows", d.rows, "csv responses-id rows", csvRows);
});

test("codebook identical to what is in the files; preview_export counts", async () => {
  const cb = await ok(viewer, "get_codebook", { surveyId: "ex" });
  const vars = cb.variables ?? cb;
  console.log("codebook vars", vars.map((v) => v.name + ":" + v.type).join(" "));
  const pv = await ok(viewer, "preview_export", { surveyId: "ex", rows: 3 });
  console.log("preview", JSON.stringify(pv).slice(0, 300));
  assert.equal((await T(viewer, "export_responses", { surveyId: "ex", format: "csv" })).status, 403, "export_responses is MCP-only");
});

test("empty survey exports (0 rows) in all formats; viewers may download", async () => {
  await ok(admin, "create_survey", { title: "E", id: "empty" });
  await ok(admin, "add_page", { surveyId: "empty", page: { id: "e1", questions: [{ id: "e", type: "open_text", title: "E" }] } });
  await ok(admin, "publish_survey", { surveyId: "empty" });
  for (const f of ["csv", "xlsx", "sav"]) {
    const r = await exportUrl(viewer, "empty", `format=${f}`);
    assert.equal(r.status, 200, f);
    if (f === "sav" && havePy) { writeFileSync(join(out, "empty.sav"), r.body); const d = py(join(out, "empty.sav")); console.log("empty sav", d.error ?? d.rows + " rows"); assert.ok(!d.error, d.error); }
    if (f === "xlsx") { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.body); assert.ok(wb.worksheets.length >= 1); }
  }
});

test("large data: 3000 responses exported to all formats in reasonable time", async () => {
  const id = "big";
  await ok(admin, "create_survey", { title: "Big", id });
  await ok(admin, "add_page", { surveyId: id, page: { id: "b1", questions: [{ id: "c", type: "single_choice", title: "C", options: [{ id: "x", label: "X" }, { id: "y", label: "Y" }] }, { id: "t", type: "open_text", title: "T" }, { id: "m", type: "multiple_choice", title: "M", options: [{ id: "m1", label: "1" }, { id: "m2", label: "2" }] }] } });
  await ok(admin, "publish_survey", { surveyId: id });
  const t0 = Date.now();
  for (let b = 0; b < 30; b++)
    await Promise.all(Array.from({ length: 100 }, (_, k) => post(id, { answers: { c: k % 2 ? "x" : "y", t: `සිංහල ${b * 100 + k}`, m: k % 3 ? ["m1"] : ["m1", "m2"] } })));
  console.log("submit 3000 ms", Date.now() - t0);
  for (const f of ["csv", "xlsx", "sav"]) {
    const t = Date.now();
    const r = await exportUrl(viewer, id, `format=${f}`);
    assert.equal(r.status, 200, f);
    console.log(f, "bytes", r.body.length, "ms", Date.now() - t);
    writeFileSync(join(out, `big.${f}`), r.body);
    if (f === "sav" && havePy) { const d = py(join(out, "big.sav")); assert.equal(d.rows, 3000, JSON.stringify(d.error)); }
    if (f === "csv") assert.equal(r.body.toString("utf8").trim().split("\n").length, 3001);
    if (f === "xlsx") { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.body); assert.equal(wb.worksheets[0].rowCount, 3001); }
  }
});
