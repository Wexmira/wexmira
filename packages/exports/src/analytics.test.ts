import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Survey } from "@wexmira/schema";
import { analyze, chiSquareP, crosstab, filterResponses, npsBySegment, npsScore, numericSummary, wilson, wordCounts, type ExportResponse } from "./index.js";

const cx = JSON.parse(readFileSync(new URL("../../schema/examples/cx-nps.json", import.meta.url), "utf8")) as Survey;
let n = 0;
const resp = (answers: Record<string, unknown>, hidden: Record<string, string> = {}): ExportResponse => ({ id: `r${++n}`, status: "complete", startedAt: "2026-12-01T10:00:00Z", completedAt: "2026-12-01T10:05:00Z", language: "en", answers, hidden });

// 10 buyers, 10 users: buyers are much happier.
const rows: ExportResponse[] = [
  ...[10, 10, 9, 9, 9, 10, 8, 9, 10, 7].map((nps) => resp({ role: "buyer", nps }, { customer_segment: "smb" })),
  ...[2, 5, 6, 3, 8, 6, 9, 4, 0, 6].map((nps) => resp({ role: "user", nps, detractor_why: nps <= 6 ? ["price"] : [] }, { customer_segment: "enterprise" })),
];

test("statistics helpers agree with textbook values", () => {
  assert.ok(Math.abs(chiSquareP(3.841, 1) - 0.05) < 0.001);
  assert.ok(Math.abs(chiSquareP(9.488, 4) - 0.05) < 0.001);
  assert.ok(Math.abs(chiSquareP(0, 3) - 1) < 1e-9);
  const s = numericSummary([2, 4, 4, 4, 5, 5, 7, 9]);
  assert.deepEqual([s.mean, s.median, s.sd], [5, 4.5, 2.14]);
  assert.deepEqual(s.ci, [3.21, 6.79]); // t(7) = 2.365
  assert.deepEqual(wilson(50, 100), [40.4, 59.6]);
  const nps = npsScore([10, 9, 8, 7, 6, 0]);
  assert.deepEqual([nps.value, nps.promoters, nps.detractors], [0, 33.3, 33.3]);
  assert.ok(nps.ci![0] < 0 && nps.ci![1] > 0);
});

test("filters are survey conditions: answers and hidden fields", () => {
  assert.equal(filterResponses(cx, rows, [{ question: "role", op: "equals", value: "buyer" }]).length, 10);
  assert.equal(filterResponses(cx, rows, [{ hidden: "customer_segment", op: "equals", value: "enterprise" }, { question: "nps", op: "lte", value: 6 }]).length, 8);
});

test("analyze: shares with intervals, NPS with interval, filtered base", () => {
  const all = analyze(cx, rows);
  const nps = all.questions.find((q) => q.id === "nps")!;
  assert.equal(nps.nps!.n, 20);
  assert.equal(nps.nps!.value, 5); // 9 promoters, 8 detractors of 20
  const buyers = analyze(cx, rows, ["nps", "role"], { filters: [{ question: "role", op: "equals", value: "buyer" }] });
  assert.equal(buyers.base, 10);
  assert.equal(buyers.questions.length, 2);
  assert.equal(buyers.questions.find((q) => q.id === "nps")!.nps!.value, 80);
  const role = buyers.questions.find((q) => q.id === "role")!;
  assert.deepEqual(role.counts!.find((c) => c.id === "buyer")!.percent, 100);
});

test("cross-tab: column percentages, significance letters and a chi-square test", () => {
  const x = crosstab(cx, rows, "nps", "role");
  assert.deepEqual(x.rows.map((r) => r.id), ["detractor", "passive", "promoter"]);
  const buyer = x.columns.findIndex((c) => c.id === "buyer");
  const user = x.columns.findIndex((c) => c.id === "user");
  assert.deepEqual([x.columns[buyer]!.base, x.columns[user]!.base], [10, 10]);
  assert.equal(x.percents[2]![buyer], 80);
  assert.deepEqual(x.higherThan[2]![buyer], [x.columns[user]!.letter], "promoters: buyers > users");
  assert.deepEqual(x.higherThan[0]![user], [x.columns[buyer]!.letter], "detractors: users > buyers");
  assert.ok(x.chiSquare && x.chiSquare.df === 2 && x.chiSquare.p < 0.01);
  assert.throws(() => crosstab(cx, rows, "nps", "promoter_why"), /no categories/);
});

test("NPS by segment and word counts (Sinhala words stay whole)", () => {
  const seg = npsBySegment(cx, rows, "nps", "role");
  assert.deepEqual(seg.segments.filter((s) => s.n).map((s) => [s.id, s.value]), [["buyer", 80], ["user", -70]]);
  assert.equal(seg.total.value, 5);
  const words = wordCounts(["Great price, great support", "මිල වැඩියි", "මිල අඩු කරන්න", "the price is OK"]);
  assert.deepEqual(words.slice(0, 3), [{ word: "price", count: 2 }, { word: "great", count: 2 }, { word: "මිල", count: 2 }].sort((a, b) => b.count - a.count || a.word.localeCompare(b.word)));
});

test("unknown questions are refused, not answered with an empty result; joiners keep Sinhala words whole (QA 1 Dec)", () => {
  assert.throws(() => analyze(cx, rows, ["ghost"]), /No answerable question 'ghost'/);
  assert.throws(() => analyze(cx, rows, [], { filters: [{ question: "ghost", op: "equals", value: 1 }] }), /Filter: no question 'ghost'/);
  assert.throws(() => filterResponses(cx, rows, [{ not: { question: "ghost", op: "answered" } }]), /no question 'ghost'/);
  assert.deepEqual(wordCounts(Array(3).fill("ශ්‍රී ලංකාව")), [{ word: "ලංකාව", count: 3 }, { word: "ශ්‍රී", count: 3 }].sort((a, b) => a.word.localeCompare(b.word)));
});
