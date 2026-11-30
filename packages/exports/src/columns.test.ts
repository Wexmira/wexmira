import assert from "node:assert/strict";
import { test } from "node:test";
import type { Survey } from "@wexmira/schema";
import { buildColumns, toCsv, type ExportResponse } from "./index.js";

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
