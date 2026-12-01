import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Survey } from "@wexmira/schema";
import { buildColumns, codebook, previewRows, toCsv, toSav, toXlsx, type ExportResponse } from "./index.js";

const resp = (answers: Record<string, unknown>, extra: Partial<ExportResponse> = {}): ExportResponse => ({
  id: "r1",
  status: "complete",
  startedAt: "2026-11-30T10:00:00Z",
  completedAt: "2026-11-30T10:05:00Z",
  language: "en",
  answers,
  ...extra,
});

test("carried-forward options keep the source codes; comments get a column", () => {
  const s: Survey = {
    schemaVersion: 1,
    title: "T",
    pages: [
      { id: "p1", questions: [{ id: "aware", type: "multiple_choice", title: "Aware", options: [{ id: "a", label: "A", value: 10 }, { id: "b", label: "B", value: 20 }] }] },
      { id: "p2", questions: [{ id: "fav", type: "single_choice", title: "Fav", allowComment: true, optionsFrom: { question: "aware" }, options: [{ id: "none", label: "None" }] }] },
    ],
  };
  const cols = buildColumns(s, { meta: false });
  assert.deepEqual(cols.map((c) => c.name), ["aware_a", "aware_b", "fav", "fav_comment"]);
  assert.deepEqual(cols[2]!.valueLabels!.map((v) => v.value), [10, 20, 3]);
  const csv = toCsv(s, [resp({ aware: ["b"], fav: "b" }, { comments: { fav: "nice" } })], { meta: false, bom: false });
  assert.equal(csv.split("\r\n")[1], "0,1,20,nice");
});

test("columns for the M1 question types, and a .sav that opens", async () => {
  const s: Survey = {
    schemaVersion: 1,
    title: "T",
    pages: [
      {
        id: "p1",
        questions: [
          { id: "img", type: "image", imageUrl: "https://img.test/a.png", alt: "A" },
          { id: "contact", type: "multiple_text", title: "Contact", items: [{ id: "name", label: "Name" }, { id: "age", label: "Age", inputType: "number" }] },
          { id: "tools", type: "tagbox", title: "Tools", options: [{ id: "x", label: "X" }, { id: "y", label: "Y" }] },
          { id: "pic", type: "image_picker", title: "Pic", options: [{ id: "red", label: "Red", imageUrl: "https://img.test/r.png" }, { id: "blue", label: "Blue", imageUrl: "https://img.test/b.png" }] },
          { id: "budget", type: "slider", title: "Budget", range: true },
          { id: "sign", type: "signature", title: "Sign" },
          { id: "total", type: "expression", title: "Total", expression: "1" },
          { id: "m", type: "matrix_dropdown", title: "M", rows: [{ id: "r1", label: "R1" }], cellOptions: [{ id: "a", label: "A" }, { id: "b", label: "B" }], columns: [{ id: "pick", label: "Pick", cellType: "dropdown" }, { id: "multi", label: "Multi", cellType: "multiple_choice" }, { id: "ok", label: "OK", cellType: "boolean" }] },
          { id: "d", type: "matrix_dynamic", title: "D", maxRows: 2, columns: [{ id: "what", label: "What", cellType: "text" }, { id: "n", label: "N", cellType: "number" }] },
        ],
      },
    ],
  };
  const cols = buildColumns(s, { meta: false });
  assert.deepEqual(cols.map((c) => c.name), [
    "contact_name", "contact_age", "tools_x", "tools_y", "pic", "budget_low", "budget_high", "sign", "total",
    "m_r1_pick", "m_r1_multi_a", "m_r1_multi_b", "m_r1_ok", "d_1_what", "d_1_n", "d_2_what", "d_2_n",
  ]);
  const r = resp({
    contact: { name: "Ann", age: "41" },
    tools: ["y"],
    pic: "blue",
    budget: [10, 90],
    sign: "data:image/png;base64,AAAA",
    total: 7,
    m: { r1: { pick: "b", multi: ["a"], ok: false } },
    d: [{ what: "Rice", n: 2 }],
  });
  const csv = toCsv(s, [r], { meta: false, bom: false });
  assert.equal(csv.split("\r\n")[1], "Ann,41,0,1,2,10,90,1,7,2,1,0,0,Rice,2,,");
  const sav = toSav(s, [r]);
  assert.equal(sav.buffer.subarray(0, 4).toString(), "$FL2");
  assert.ok((await toXlsx(s, [r])).length > 1000);
});

test("dynamic panel entries export one block of columns per entry slot", () => {
  const s: Survey = {
    schemaVersion: 1,
    title: "T",
    pages: [
      {
        id: "p1",
        questions: [
          { id: "sec", type: "panel", questions: [{ id: "name", type: "open_text", title: "Name" }] },
          {
            id: "kids",
            type: "dynamic_panel",
            title: "Kids",
            maxPanels: 2,
            template: [
              { id: "age", type: "open_text", inputType: "number", title: "Age" },
              { id: "sport", type: "multiple_choice", title: "Sport", options: [{ id: "cricket", label: "Cricket" }, { id: "rugby", label: "Rugby" }] },
            ],
          },
        ],
      },
    ],
  };
  const cols = buildColumns(s, { meta: false });
  assert.deepEqual(cols.map((c) => c.name), ["name", "kids_count", "kids_1_age", "kids_1_sport_cricket", "kids_1_sport_rugby", "kids_2_age", "kids_2_sport_cricket", "kids_2_sport_rugby"]);
  const csv = toCsv(s, [resp({ name: "Ann", kids: [{ age: 7, sport: ["rugby"] }] })], { meta: false, bom: false });
  assert.equal(csv.split("\r\n")[1], "Ann,1,7,0,1,,,");
});

test("CSV and XLSX neutralise text a spreadsheet would run as a formula (QA 1 Dec 2026)", async () => {
  const s: Survey = {
    schemaVersion: 1,
    title: "T",
    pages: [{ id: "p1", questions: [{ id: "txt", type: "open_text", title: "=cmd|' /C calc'!A0" }] }],
  };
  const payloads = ['=HYPERLINK("http://evil","x")', "+1+cmd", "-2+3", "@SUM(A1)", "\t=1", "＝1", "plain"];
  const rows = payloads.map((p, i) => resp({ txt: p }, { id: `r${i}` }));
  const csv = toCsv(s, rows, { meta: false, bom: false, header: "labels" });
  const lines = csv.split("\r\n");
  assert.equal(lines[0], "'=cmd|' /C calc'!A0", "a formula-like question title in the header");
  assert.deepEqual(lines.slice(1, -1), ['"\'=HYPERLINK(""http://evil"",""x"")"', "'+1+cmd", "'-2+3", "'@SUM(A1)", "'\t=1", "'＝1", "plain"]);
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await toXlsx(s, rows, { meta: false })) as never);
  const cells = wb.getWorksheet("Responses")!.getColumn(1).values.slice(2);
  assert.deepEqual(cells, payloads.map((p) => (p === "plain" ? p : `'${p}`)));
  assert.equal(wb.getWorksheet("Variables")!.getCell("B2").value, "'=cmd|' /C calc'!A0");
});

test("numbers are never prefixed, and missing fields export as empty cells, not 'undefined' (QA 1 Dec 2026)", () => {
  const s: Survey = { schemaVersion: 1, title: "T", pages: [{ id: "p1", questions: [{ id: "nps", type: "nps", title: "NPS" }] }] };
  const r = { id: "r1", status: "partial", startedAt: "2026-11-30T10:00:00Z", answers: { nps: -0 } } as unknown as ExportResponse;
  const csv = toCsv(s, [r, resp({ nps: 7 })], { bom: false });
  assert.ok(!csv.includes("undefined"), csv);
  assert.equal(csv.split("\r\n")[1], "r1,partial,2026-11-30T10:00:00Z,,,0");
});

test(".sav keeps open text longer than 255 bytes as an SPSS very long string (QA 1 Dec 2026)", () => {
  const s: Survey = { schemaVersion: 1, title: "T", pages: [{ id: "p1", questions: [{ id: "comment", type: "open_text", title: "Comment" }, { id: "nps", type: "nps", title: "NPS" }] }] };
  const long = "තුති ".repeat(80) + "END"; // 403 characters, 1043 bytes
  const bytes = Buffer.from(long, "utf8");
  const { buffer, warnings } = toSav(s, [resp({ comment: long, nps: 9 }), resp({ comment: "short", nps: 3 }, { id: "r2" })], { meta: false });
  assert.deepEqual(warnings, []);
  // ceil(1043 / 252) = 5 segments: four of width 255 (32 slots each) and a last one of 1043 - 4 * 252 = 35 (5 slots), then nps
  assert.equal(buffer.readInt32LE(68), 4 * 32 + 5 + 1, "case size in 8-byte slots");
  assert.ok(buffer.includes(Buffer.from("COMMENT=01043\0\t")), "record 7.14 names the variable and its width");
  for (let k = 0; k * 255 < bytes.length; k++) assert.ok(buffer.includes(bytes.subarray(k * 255, (k + 1) * 255)), `segment ${k + 1} holds its 255 bytes`);
  assert.equal(toSav(s, [resp({ comment: "x".repeat(40_000) })]).warnings.length, 1, "only text over SPSS's 32767 bytes is cut");
});

test("export options: only chosen questions (a panel brings its questions), no metadata, labels in another language; codebook and preview agree", async () => {
  const survey = {
    schemaVersion: 1,
    title: "Options",
    defaultLanguage: "en",
    languages: ["en", "si"],
    hiddenFields: [{ id: "segment" }],
    pages: [
      {
        id: "p1",
        questions: [
          { id: "fruit", type: "single_choice", title: { en: "Fruit?", si: "පලතුරු?" }, options: [{ id: "mango", label: { en: "Mango", si: "අඹ" } }, { id: "banana", label: { en: "Banana", si: "කෙසෙල්" } }] },
          { id: "box", type: "panel", title: "About you", questions: [{ id: "age", type: "open_text", inputType: "number", title: "Age" }, { id: "city", type: "open_text", title: "City" }] },
          { id: "note", type: "open_text", title: "Anything else?" },
        ],
      },
    ],
  } as unknown as Survey;
  const r = resp({ fruit: "banana", age: 34, city: "Kandy", note: "=cmd" }, { hidden: { segment: "smb" } });

  const all = codebook(survey).map((c) => c.name);
  assert.deepEqual(all, ["response_id", "status", "started_at", "completed_at", "language", "segment", "fruit", "age", "city", "note"]);
  const some = codebook(survey, { questions: ["fruit", "box"], meta: false, language: "si" });
  assert.deepEqual(some.map((c) => c.name), ["segment", "fruit", "age", "city"], "hidden fields stay; panel brings age and city; no metadata");
  assert.deepEqual([some[1]!.label, some[1]!.valueLabels], ["පලතුරු?", [{ value: 1, label: "අඹ" }, { value: 2, label: "කෙසෙල්" }]]);

  assert.deepEqual(previewRows(survey, [r], { questions: ["fruit", "note"], meta: false, labels: true, language: "si" }), [["smb", "කෙසෙල්", "'=cmd"]]);
  const csv = toCsv(survey, [r], { questions: ["fruit"], meta: false, header: "labels" });
  assert.equal(csv, "﻿segment,Fruit?\r\nsmb,2\r\n");
  const sav = toSav(survey, [r], { questions: ["fruit"], meta: false, language: "si" });
  assert.equal(sav.buffer.subarray(0, 4).toString(), "$FL2");
  assert.ok(sav.buffer.includes(Buffer.from("කෙසෙල්")), "Sinhala value labels in the .sav");
  const xlsx = await toXlsx(survey, [r], { questions: ["box"], meta: false });
  assert.equal(xlsx.subarray(0, 2).toString(), "PK");
});

test("SAV text is formula-safe like CSV/XLSX; a date question is a real date; seen-but-empty multiple choice is 0, never shown is missing (QA 1 Dec 2026)", async () => {
  const s: Survey = {
    schemaVersion: 1,
    title: "T",
    pages: [{ id: "p1", questions: [
      { id: "txt", type: "open_text", title: "Text" },
      { id: "dt", type: "date", title: "Date" },
      { id: "mc", type: "multiple_choice", title: "MC", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] },
    ] }],
  };
  const rows = [
    resp({ txt: "=SUM(1+1)", dt: "2026-11-30", mc: ["b"] }),
    resp({ txt: "@x", dt: "not a date" }, { id: "r2", meta: { skipped: ["mc"] } }), // shown, nothing ticked
    resp({ txt: "plain" }, { id: "r3" }), // mc never shown
  ];
  assert.deepEqual(codebook(s, { meta: false }).map((c) => c.type), ["string", "date", "number", "number"]);
  assert.deepEqual(previewRows(s, rows, { meta: false }), [
    ["'=SUM(1+1)", "2026-11-30", 0, 1],
    ["'@x", null, 0, 0],
    ["plain", null, null, null],
  ]);
  const sav = toSav(s, rows, { meta: false }).buffer;
  assert.ok(sav.includes("'=SUM(1+1)") && !sav.includes(" =SUM") && sav.includes("'@x"), "SAV strings escaped");
  const date11 = Buffer.alloc(4);
  date11.writeInt32LE((20 << 16) | (11 << 8));
  assert.ok(sav.includes(date11), "DATE11 print format");
  const xlsx = await toXlsx(s, rows, { meta: false });
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsx as unknown as ArrayBuffer);
  const cell = wb.getWorksheet("Responses")!.getCell("B2");
  assert.ok(cell.value instanceof Date && (cell.value as Date).toISOString().startsWith("2026-11-30"));
  assert.equal(cell.numFmt, "yyyy-mm-dd");
  // Read the .sav back with pyreadstat when Python has it.
  const file = join(mkdtempSync(join(tmpdir(), "wx-sav-")), "t.sav");
  writeFileSync(file, sav);
  const py = spawnSync("python", ["-I", "-X", "utf8", "-c", "import json,sys,pyreadstat as p; d,m=p.read_sav(sys.argv[1], output_format='dict'); print(json.dumps({'dt': [str(x) for x in d['dt']], 'mc_a': [None if x != x else x for x in d['mc_a']], 'txt': list(d['txt']), 'fmt': m.original_variable_types['dt']}))", file], { encoding: "utf8" });
  if (py.status === 0) {
    const got = JSON.parse(py.stdout);
    assert.equal(got.dt[0], "2026-11-30");
    assert.equal(got.fmt, "DATE11");
    assert.deepEqual(got.mc_a, [0, 0, null]);
    assert.deepEqual(got.txt, ["'=SUM(1+1)", "'@x", "plain"]);
  } else console.log("[sav test] pyreadstat not available, skipped reading the .sav back");
});
