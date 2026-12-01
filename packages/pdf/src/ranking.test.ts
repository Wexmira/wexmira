/**
 * Ranking and multi-select limits on paper: the questionnaire says how many
 * to rank or choose from the question's settings (no fixed "1, 2, 3"), a
 * filled top-N answer lists the ranked items first, and the results report
 * shows the ranking table. HTML only, so no browser is needed.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Survey } from "@wexmira/schema";
import { analyze, type ExportResponse } from "@wexmira/exports";
import { responseHtml, resultsHtml, surveyHtml } from "./index.js";

const items = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"].map((label, i) => ({ id: `i${i + 1}`, label }));
const s: Survey = {
  schemaVersion: 1,
  title: "Paper",
  pages: [
    {
      id: "p",
      questions: [
        { id: "full", type: "ranking", title: "Full", options: items },
        { id: "top", type: "ranking", title: "Top", rankMode: "top", rankTop: 2, options: items },
        { id: "pick", type: "multiple_choice", title: "Pick", maxSelect: 2, options: items },
        { id: "any", type: "multiple_choice", title: "Any", options: items },
      ],
    },
  ],
};

test("blank questionnaire: instructions follow the settings", () => {
  const h = surveyHtml(s);
  assert.ok(h.includes("Put all 5 items in order: 1 is the top."));
  assert.ok(h.includes("Pick and rank your top 2: 1 is the top."));
  assert.ok(h.includes("Choose up to 2"));
  assert.ok(!h.includes("Number them 1 (first), 2, 3"), "the old fixed text is gone");
  assert.equal((h.match(/Tick all that apply/g) ?? []).length, 1, "only the unlimited multi-select says 'all that apply'");
});

test("filled answer: ranked items first with their numbers", () => {
  const h = responseHtml(s, { id: "r1", status: "complete", startedAt: "", completedAt: "", answers: { top: ["i4", "i2"] } } as never);
  const top = h.slice(h.indexOf("Top"));
  assert.ok(top.indexOf("Delta") < top.indexOf("Beta") && top.indexOf("Beta") < top.indexOf("Alpha"), "Delta (1), Beta (2), then the unranked items");
  assert.ok(!h.includes("1 is the top"), "no instruction on a filled answer");
});

test("results report: ranking table with score and positions", () => {
  const rows: ExportResponse[] = [
    { id: "a", status: "complete", startedAt: "", completedAt: "", language: "en", answers: { top: ["i4", "i2"] } },
    { id: "b", status: "complete", startedAt: "", completedAt: "", language: "en", answers: { top: ["i4", "i1"] } },
  ];
  const h = resultsHtml(s, { total: 2, ...analyze(s, rows, ["top"]) });
  assert.ok(h.includes("Top 2 ranking"));
  assert.match(h, /<td>Delta<\/td><td>2<\/td><td>1<\/td><td>2<\/td><td>2<\/td><td>0<\/td>/, "Delta: score 2, mean rank 1, ranked by 2, #1 = 2, #2 = 0");
});

test("QA 2 Dec: results report says '1 point' for a top-1 ranking, uses the survey language and an entity dash for unranked items", () => {
  const one: Survey = { schemaVersion: 1, title: "One", pages: [{ id: "p", questions: [{ id: "t1", type: "ranking", title: "Top one", rankMode: "top", rankTop: 1, options: items }] }] };
  const rows: ExportResponse[] = [{ id: "a", status: "complete", startedAt: "", completedAt: "", language: "en", answers: { t1: ["i2"] } }];
  const h = resultsHtml(one, { total: 1, ...analyze(one, rows, ["t1"]) });
  assert.ok(h.includes("rank 1 earns 1 point,"), "singular");
  assert.ok(!h.includes("1 points"));
  assert.match(h, /<td>Alpha<\/td><td>0<\/td><td>&ndash;<\/td>/, "nobody ranked Alpha: mean rank shows an HTML-entity dash");
  const si: Survey = { ...one, defaultLanguage: "si", languages: ["si"] } as Survey;
  const hs = resultsHtml(si, { total: 1, ...analyze(si, rows, ["t1"]) });
  assert.ok(hs.includes("ඉහළම 1 පෙළගැස්ම"), "Sinhala summary");
  assert.ok(!/Top 1 ranking|earns/.test(hs), "no English summary in a Sinhala survey");
});
