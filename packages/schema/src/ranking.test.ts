/**
 * Ranking "rank how many" (regression: the respondent was always told to rank
 * 3 items and could never satisfy a top-N question) and the multi-select
 * limits: the numbers come from the question's settings everywhere.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { choiceInstruction, importSurveyJs, localizeMessage, rankingInstruction, rankingLimits, rankingResultSummary, run, validateAnswer, validateSurvey, type Question, type Survey } from "./index.js";

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `i${i + 1}`, label: `Item ${i + 1}` }));
const rq = (extra: Record<string, unknown> = {}, n = 5) => ({ id: "rank", type: "ranking", title: "Rank", options: items(n), ...extra }) as Question;
const ids = (n: number) => items(n).map((o) => o.id);

test("rankingLimits: default is every item; rankTop alone means top N; rankMin sets the fewest", () => {
  assert.deepEqual(rankingLimits({}, 5), { mode: "all", min: 5, max: 5, of: 5 });
  assert.deepEqual(rankingLimits({}, 7), { mode: "all", min: 7, max: 7, of: 7 }, "not a fixed 3");
  assert.deepEqual(rankingLimits({ rankTop: 3 }, 6), { mode: "top", min: 3, max: 3, of: 6 });
  assert.deepEqual(rankingLimits({ rankMode: "top", rankTop: 4, rankMin: 2 }, 6), { mode: "top", min: 2, max: 4, of: 6 });
  assert.deepEqual(rankingLimits({ rankMode: "top", rankTop: 9 }, 4), { mode: "top", min: 4, max: 4, of: 4 }, "capped at the items on offer");
  assert.deepEqual(rankingLimits({ rankMode: "all", rankTop: 2 }, 4), { mode: "all", min: 4, max: 4, of: 4 }, "rankTop is ignored in all mode");
});

test("engine: all mode needs every item, top N exactly N, a range between min and max", () => {
  assert.equal(validateAnswer(rq(), ids(5)), null);
  assert.equal(validateAnswer(rq(), ids(3)), "Rank all 5 options");
  assert.equal(validateAnswer(rq({}, 4), ids(4)), null, "four items: rank four, not three");
  assert.equal(validateAnswer(rq({ rankTop: 3 }, 6), ids(3)), null);
  assert.equal(validateAnswer(rq({ rankTop: 3 }, 6), ids(6)), "Rank 3 options", "the old renderer sent every item for a top-3 question");
  assert.equal(validateAnswer(rq({ rankMode: "top", rankTop: 3, rankMin: 1 }, 6), ids(1)), null);
  assert.equal(validateAnswer(rq({ rankMode: "top", rankTop: 3, rankMin: 1 }, 6), ids(2)), null);
  assert.equal(validateAnswer(rq({ rankMode: "top", rankTop: 3, rankMin: 2 }, 6), ids(1)), "Rank 2 to 3 options");
  assert.equal(validateAnswer(rq({ rankMode: "top", rankTop: 3, rankMin: 2 }, 6), ids(4)), "Rank 2 to 3 options");
  assert.equal(validateAnswer(rq({ rankTop: 2 }), ["i1", "i1"]), "Each option can be ranked once");
  assert.equal(validateAnswer(rq({ rankTop: 2 }), undefined), null, "optional and empty is fine");
  assert.equal(validateAnswer(rq({ rankTop: 2, required: true }), undefined), "This question is required");
});

test("a whole run accepts a top-N ranking and keeps it in rank order", () => {
  const s: Survey = { schemaVersion: 1, title: "R", pages: [{ id: "p", questions: [rq({ rankMode: "top", rankTop: 2, required: true }, 6)] }] };
  const r = run(s, { answers: { rank: ["i4", "i2"] } });
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.answers.rank, ["i4", "i2"]);
  assert.equal(run(s, { answers: { rank: ids(6) } }).issues[0]!.message, "Rank 2 options");
});

test("the instruction follows the setting (en, si, ta) and the engine messages translate", () => {
  assert.equal(rankingInstruction("en", rankingLimits({}, 5)), "Put all 5 items in order: 1 is the top.");
  assert.equal(rankingInstruction("en", rankingLimits({ rankTop: 3 }, 6)), "Pick and rank your top 3: 1 is the top.");
  assert.equal(rankingInstruction("en", rankingLimits({ rankMode: "top", rankTop: 4, rankMin: 1 }, 6)), "Pick and rank up to 4 items: 1 is the top.");
  assert.equal(rankingInstruction("en", rankingLimits({ rankMode: "top", rankTop: 4, rankMin: 2 }, 6)), "Pick and rank 2 to 4 items: 1 is the top.");
  for (const lang of ["si", "ta"]) {
    assert.match(rankingInstruction(lang, rankingLimits({}, 7)), /7/);
    assert.doesNotMatch(rankingInstruction(lang, rankingLimits({}, 7)), /\{/);
    assert.match(localizeMessage("Rank all 7 options", lang), /7/);
    assert.notEqual(localizeMessage("Rank all 7 options", lang), "Rank all 7 options");
    assert.match(localizeMessage("Rank 2 to 4 options", lang), /2.*4/);
  }
});

test("multi-select hint follows minSelect/maxSelect", () => {
  assert.equal(choiceInstruction("en", undefined, undefined, 5), null);
  assert.equal(choiceInstruction("en", undefined, 2, 5), "Choose up to 2");
  assert.equal(choiceInstruction("en", undefined, 5, 5), null, "a max equal to the options limits nothing");
  assert.equal(choiceInstruction("en", 2, 4, 6), "Choose 2 to 4");
  assert.equal(choiceInstruction("en", 3, 3, 6), "Choose 3");
  assert.equal(choiceInstruction("en", 2, undefined, 6), "Choose at least 2");
  assert.equal(choiceInstruction("en", 1, undefined, 6), null);
});

test("validate_survey checks the ranking settings", () => {
  const s = (q: Record<string, unknown>): Survey => ({ schemaVersion: 1, title: "R", pages: [{ id: "p", questions: [rq(q, 4)] }] });
  assert.ok(validateSurvey(s({ rankMode: "top", rankTop: 3, rankMin: 2 })).ok);
  assert.match(JSON.stringify(validateSurvey(s({ rankMode: "top", rankTop: 2, rankMin: 3 })).errors), /rankMin is larger than rankTop/);
  assert.match(JSON.stringify(validateSurvey(s({ rankTop: 6 })).errors), /rankTop is larger/);
  assert.match(JSON.stringify(validateSurvey(s({ rankMode: "all", rankTop: 2 })).warnings), /only apply when rankMode is 'top'/);
  assert.match(JSON.stringify(validateSurvey(s({ rankMode: "top" })).warnings), /without rankTop/);
  assert.match(JSON.stringify(validateSurvey(s({ rankMode: "top", rankTop: 2, defaultValue: ["i1", "i2", "i3"] })).errors), /Rank 2 options/);
});

test("SurveyJS select-to-rank with maxSelectedChoices imports as a top-N ranking", () => {
  const { survey } = importSurveyJs({
    pages: [{ name: "p", elements: [{ type: "ranking", name: "r", selectToRankEnabled: true, maxSelectedChoices: 3, minSelectedChoices: 1, choices: ["a", "b", "c", "d", "e"] }, { type: "ranking", name: "all", choices: ["a", "b"] }] }],
  });
  const [top, all] = survey.pages[0]!.questions as Extract<Question, { type: "ranking" }>[];
  assert.deepEqual([top!.rankMode, top!.rankTop, top!.rankMin], ["top", 3, 1]);
  assert.equal(all!.rankMode, undefined);
  assert.equal(all!.rankTop, undefined);
});

test("QA 2 Dec: ranking results summary is singular for 1 and in the survey's language", () => {
  assert.equal(rankingResultSummary("en", "top", 1), "Top 1 ranking. Score: rank 1 earns 1 point, unranked 0, averaged over respondents.");
  assert.equal(rankingResultSummary("en", "all", 5), "Full ranking of 5 items. Score: rank 1 earns 5 points, unranked 0, averaged over respondents.");
  for (const lang of ["si", "ta"]) {
    const t = rankingResultSummary(lang, "top", 3);
    assert.ok(!/ranking|Score|points/.test(t), `${lang}: no English left (${t})`);
    assert.match(t, /3/);
  }
});

test("QA 2 Dec: an image picker with maxSelect above 1 but no multiple is refused (it would stay single-pick)", () => {
  const pics = [1, 2, 3, 4].map((n) => ({ id: `p${n}`, label: `Pic ${n}`, imageUrl: "https://example.com/p.png" }));
  const s = (q: Record<string, unknown>): Survey => ({ schemaVersion: 1, title: "I", pages: [{ id: "p", questions: [{ id: "ip", type: "image_picker", title: "Pics", options: pics, ...q } as Question] }] });
  const bad = validateSurvey(s({ maxSelect: 3 }));
  assert.equal(bad.ok, false);
  assert.match(JSON.stringify(bad.errors), /set multiple: true/);
  assert.equal(validateSurvey(s({ minSelect: 2 })).ok, false);
  assert.ok(validateSurvey(s({ multiple: true, maxSelect: 3 })).ok);
  const one = validateSurvey(s({ maxSelect: 1 }));
  assert.ok(one.ok, "maxSelect 1 on a single pick is harmless");
  assert.match(JSON.stringify(one.warnings), /only apply when multiple is true/);
  // SurveyJS ignores the limits on a single-pick image picker, so the import leaves them out
  const { survey } = importSurveyJs({ pages: [{ name: "p", elements: [{ type: "imagepicker", name: "ip", maxSelectedChoices: 3, choices: [{ value: "a", imageLink: "https://example.com/a.png" }, { value: "b", imageLink: "https://example.com/b.png" }] }] }] });
  const ip = survey.pages[0]!.questions[0] as Extract<Question, { type: "image_picker" }>;
  assert.equal(ip.maxSelect, undefined);
  assert.ok(validateSurvey(survey).ok);
});
