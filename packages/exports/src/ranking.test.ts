/**
 * Ranking exports and results for full and top-N rankings: one rank column per
 * item in CSV, XLSX and SPSS (items left out of a top N are empty), and the
 * results summary with mean rank, positions and score.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Survey } from "@wexmira/schema";
import { analyze, buildColumns, summarize, toCsv, toSav, toXlsx, type ExportResponse } from "./index.js";

const opts = [["a", "Alpha"], ["b", "Beta"], ["c", "Gamma"], ["d", "Delta"], ["e", "Epsilon"]].map(([id, label]) => ({ id: id!, label: label! }));
const s: Survey = {
  schemaVersion: 1,
  title: "Ranks",
  pages: [
    {
      id: "p",
      questions: [
        { id: "full", type: "ranking", title: "Full", options: opts.slice(0, 4) },
        { id: "top", type: "ranking", title: "Top", rankMode: "top", rankTop: 2, options: opts },
      ],
    },
  ],
};
const resp = (i: number, answers: Record<string, unknown>): ExportResponse => ({ id: `r${i}`, status: "complete", startedAt: "2026-12-02T00:00:00Z", completedAt: "2026-12-02T00:01:00Z", language: "en", answers });
const rows = [resp(1, { full: ["b", "a", "d", "c"], top: ["e", "a"] }), resp(2, { full: ["a", "b", "c", "d"], top: ["e", "c"] }), resp(3, { top: ["a", "e"] })];

test("columns: one rank per item; top-N leaves unranked items empty and says so in the label", () => {
  const cols = buildColumns(s, { meta: false });
  assert.deepEqual(cols.map((c) => c.name), ["full_a", "full_b", "full_c", "full_d", "top_a", "top_b", "top_c", "top_d", "top_e"]);
  assert.equal(cols[0]!.label, "Full - rank of Alpha");
  assert.equal(cols[4]!.label, "Top - rank of Alpha (top 2, empty = not ranked)");
  const csv = toCsv(s, rows, { meta: false, bom: false }).split("\r\n");
  assert.equal(csv[1], "2,1,4,3,2,,,,1");
  assert.equal(csv[2], "1,2,3,4,,,2,,1");
  assert.equal(csv[3], ",,,,1,,,,2", "no full ranking answered: empty, not 0");
});

test("xlsx holds the same ranks", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await toXlsx(s, rows, { meta: false })) as never);
  const sheet = wb.getWorksheet("Responses")!;
  const row = (n: number) => Array.from({ length: 9 }, (_, i) => sheet.getRow(n).getCell(i + 1).value ?? "");
  assert.deepEqual(row(2), [2, 1, 4, 3, 2, "", "", "", 1]);
  assert.deepEqual(row(4), ["", "", "", "", 1, "", "", "", 2]);
});

test(".sav: ordinal rank variables, unranked top-N items missing (read back with pyreadstat when Python has it)", (t) => {
  const { buffer, warnings } = toSav(s, rows, { meta: false });
  assert.deepEqual(warnings, []);
  const dir = mkdtempSync(join(tmpdir(), "wx-rank-"));
  const file = join(dir, "r.sav");
  writeFileSync(file, buffer);
  try {
    const py = spawnSync("python", ["-I", "-X", "utf8", "-c", "import json,sys,math,pyreadstat as p; d,m=p.read_sav(sys.argv[1], output_format='dict'); print(json.dumps({k: [None if (x is None or (isinstance(x, float) and math.isnan(x))) else x for x in v] for k, v in d.items()}))", file], { encoding: "utf8" });
    if (py.status !== 0) return t.skip("pyreadstat not available");
    const d = JSON.parse(py.stdout);
    assert.deepEqual(d.full_b, [1, 2, null]);
    assert.deepEqual(d.top_e, [1, 1, 2]);
    assert.deepEqual(d.top_b, [null, null, null]);
    assert.deepEqual(d.top_c, [null, 2, null]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("results: mean rank, positions and score for top-N and full rankings", () => {
  const by = Object.fromEntries(summarize(s, rows).map((q) => [q.id, q]));
  const top = by.top!.ranking!;
  assert.equal(top.mode, "top");
  assert.equal(top.positions, 2, "a top-2 question counts two positions, not every item");
  const e = top.items.find((i) => i.id === "e")!;
  assert.deepEqual([e.ranked, e.meanRank, e.byPosition, e.score], [3, 1.33, [2, 1], 1.67]);
  const b = top.items.find((i) => i.id === "b")!;
  assert.deepEqual([b.ranked, b.meanRank, b.score], [0, null, 0]);
  assert.deepEqual(by.top!.counts!.map((c) => [c.id, c.count]), [["a", 1], ["b", 0], ["c", 0], ["d", 0], ["e", 2]], "counts stay 'ranked first'");
  const full = by.full!.ranking!;
  assert.deepEqual([full.mode, full.positions], ["all", 4]);
  assert.deepEqual(full.items.find((i) => i.id === "a")!.byPosition, [1, 1, 0, 0]);
  assert.equal(analyze(s, rows, ["top"]).questions[0]!.ranking!.positions, 2, "analyze_question passes the ranking through");
});
