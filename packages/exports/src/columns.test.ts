import assert from "node:assert/strict";
import { test } from "node:test";
import type { Survey } from "@wexmira/schema";
import { buildColumns, toCsv, toSav, toXlsx, type ExportResponse } from "./index.js";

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
