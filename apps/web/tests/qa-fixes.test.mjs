/**
 * QA (1 Dec 2026, retest): the six minor bugs of the email/collection/export report, against the real server on a temp SQLite file.
 *  1/2 are asserted again in qa-mail-collect.test.mjs (preview uses the contact, text/plain is raw text).
 *  3 double-click on Submit with a client id  -> one response + 409
 *  4 SAV text is formula-safe like CSV/XLSX
 *  5 a date question is a real date in SAV / XLSX, YYYY-MM-DD in CSV
 *  6 multiple choice: seen-but-empty is 0, never-shown is missing
 * Run: node --experimental-sqlite --no-warnings --test apps/web/tests/qa-fixes.test.mjs (after npm run build; SAV checks skip without pyreadstat)
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import ExcelJS from "exceljs";
import { client, root, startServer } from "./qa-helpers.mjs";

let s, admin, base;
const out = mkdtempSync(join(tmpdir(), "wx-fix-"));
const ok = async (name, args = {}) => {
  const r = await admin("POST", `/api/tools/${name}`, args);
  assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const post = (id, body) => fetch(`${base}/api/public/surveys/${id}/responses`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const havePy = spawnSync("python", ["-I", "-c", "import pyreadstat"]).status === 0;
const py = (file) => {
  const r = spawnSync("python", ["-I", join(root, "qa/read_exports.py"), file], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" }, maxBuffer: 50 * 1024 * 1024 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

before(async () => {
  s = await startServer({ WEXMIRA_API_KEY: "k" });
  base = s.base;
  admin = client(base);
  await admin("POST", "/api/auth/setup", { email: "a@x.com", password: "admin-pass-1" });
  await ok("create_survey", { title: "Fixes", id: "fx" });
  await ok("add_page", { surveyId: "fx", page: { id: "pa", questions: [
    { id: "txt", type: "open_text", title: "Text" },
    { id: "dt", type: "date", title: "Date" },
    { id: "multi", type: "multiple_choice", title: "Multi", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
    { id: "gate", type: "boolean", title: "Gate" },
  ] }, });
  await ok("add_page", { surveyId: "fx", page: { id: "pb", showIf: { question: "gate", op: "equals", value: true }, questions: [
    { id: "multi2", type: "multiple_choice", title: "Only when gate", options: [{ id: "x", label: "X" }, { id: "y", label: "Y" }] },
  ] } });
  await ok("publish_survey", { surveyId: "fx" });
});
after(() => s.stop());

test("minor 3: a client-chosen response id makes concurrent double submits save once", async () => {
  const responseId = crypto.randomUUID();
  const body = { answers: { txt: "once", gate: false }, responseId };
  const [a, b] = await Promise.all([post("fx", body), post("fx", body)]);
  const codes = [a.status, b.status].sort();
  assert.deepEqual(codes, [200, 409], `statuses ${codes}`);
  const list = await ok("list_responses", { surveyId: "fx" });
  const rows = (list.responses ?? list).filter((r) => JSON.stringify(r).includes(responseId));
  assert.equal(rows.length, 1, "exactly one stored response");
  // a sequential resend is refused too, and a malformed id is not accepted as an id
  assert.equal((await post("fx", body)).status, 409);
  const bad = await post("fx", { answers: { txt: "x", gate: false }, responseId: "not-a-uuid" });
  assert.ok([200, 400].includes(bad.status), `malformed id -> ${bad.status}`);
  if (bad.status === 200) assert.notEqual((await bad.json()).responseId, "not-a-uuid");
});

test("minor 3b: a partial save with a client id continues with the same id, finishing it once", async () => {
  const responseId = crypto.randomUUID();
  const p = await post("fx", { answers: { txt: "part" }, finished: false, responseId });
  assert.equal(p.status, 200);
  assert.equal((await p.json()).responseId, responseId);
  const f = await post("fx", { answers: { txt: "part", gate: false }, responseId });
  assert.equal(f.status, 200);
  assert.equal((await post("fx", { answers: { txt: "again", gate: false }, responseId })).status, 409);
});

test("minor 4-6: SAV, XLSX and CSV for formula text, dates and empty multiple choice", async () => {
  // gate=true shows multi2; gate=false never shows it (missing); multi=[] is seen-but-empty
  await post("fx", { answers: { txt: "=SUM(1+1)", dt: "2026-11-30", multi: [], gate: true, multi2: [] } });
  await post("fx", { answers: { txt: "@evil", dt: "2026-12-25", multi: ["a"], gate: false } });
  await post("fx", { answers: { txt: "+cmd|' /C calc'!A0", multi: ["b"], gate: true, multi2: ["y"] } });
  await post("fx", { answers: { txt: "-1+2", gate: false } });

  const csv = (await admin("GET", "/api/surveys/fx/export?format=csv&status=complete")).body.toString("utf8");
  assert.ok(!/(^|,)=SUM/m.test(csv) && !/(^|,)@evil/m.test(csv) && !/(^|,)\+cmd/m.test(csv), "CSV formula text escaped");
  assert.match(csv, /2026-11-30/, "CSV date is YYYY-MM-DD");

  const x = await admin("GET", "/api/surveys/fx/export?format=xlsx&status=complete");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(x.body);
  const ws = wb.worksheets[0];
  const header = ws.getRow(1).values.slice(1);
  const dtCol = header.indexOf("dt") + 1;
  assert.ok(dtCol > 0, `dt column in ${header}`);
  let dates = 0, formulas = 0;
  ws.eachRow((row, n) => { if (n > 1 && row.getCell(dtCol).value instanceof Date) dates++; row.eachCell((c) => { if (c.type === ExcelJS.ValueType.Formula) formulas++; }); });
  assert.equal(dates, 2, "date cells are real Excel dates");
  assert.equal(formulas, 0);

  if (!havePy) return;
  const r = await admin("GET", "/api/surveys/fx/export?format=sav&status=complete");
  const f = join(out, "fx.sav");
  writeFileSync(f, r.body);
  const d = py(f);
  const strings = d.firstRows.flatMap((row) => Object.values(row)).filter((v) => typeof v === "string");
  assert.ok(!strings.some((v) => /^[=+@]/.test(v)), `SAV strings not formula-safe: ${strings.filter((v) => /^[=+@]/.test(v))}`);
  assert.ok(strings.some((v) => v.includes("SUM(1+1)")), "text kept, only neutralised");
  assert.match(d.types.dt ?? "", /double|float|numeric/i, `dt type ${d.types.dt}`);
  const dtVals = d.firstRows.map((row) => row.dt).filter((v) => v !== null && v !== undefined);
  assert.equal(dtVals.length, 2, `dates ${JSON.stringify(dtVals)}`);
  assert.ok(dtVals.every((v) => typeof v !== "string" || /2026/.test(v)), JSON.stringify(dtVals));
  // multiple choice option columns: find them
  const cols = d.columns.filter((c) => c.startsWith("multi"));
  const rowOf = (txtStart) => d.firstRows.find((row) => typeof row.txt === "string" && row.txt.includes(txtStart));
  const seenEmpty = rowOf("SUM(1+1)"); // multi = [] and multi2 = []
  const neverShown = rowOf("1+2"); // gate=false -> multi2 never shown; multi never answered
  console.log("multi columns", cols.join(","), JSON.stringify(cols.map((c) => [c, seenEmpty[c], neverShown[c]])));
  assert.ok(cols.length >= 4);
  const m2 = cols.filter((c) => c.startsWith("multi2"));
  for (const c of m2) {
    assert.equal(seenEmpty[c], 0, `seen-but-empty ${c} is 0`);
    assert.ok(neverShown[c] === null || neverShown[c] === undefined || Number.isNaN(neverShown[c]), `never shown ${c} is missing, got ${neverShown[c]}`);
  }
});
