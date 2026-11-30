import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { allQuestions, ops, validateSurvey, type Survey } from "./index.js";

const example = JSON.parse(readFileSync(new URL("../examples/cx-nps.json", import.meta.url), "utf8")) as Survey;

test("duplicate a page: fresh ids, internal references follow, outside ones stay", () => {
  let s = ops.setShowIf(example, "drivers", { question: "nps", op: "answered" });
  s = ops.duplicatePage(s, "drivers");
  assert.deepEqual(validateSurvey(s).errors, []);
  const copy = s.pages[s.pages.findIndex((p) => p.id === "drivers") + 1]!;
  assert.equal(copy.id, "drivers_copy");
  assert.ok(copy.questions.every((q) => q.id.endsWith("_copy")));
  assert.deepEqual(copy.showIf, { question: "nps", op: "answered" }, "reference to a question outside the copy is kept");

  const again = ops.duplicatePage(s, "drivers", { newId: "drivers_b" });
  assert.ok(again.pages.some((p) => p.id === "drivers_b"));
  assert.ok(allQuestions(again).some((q) => q.id.endsWith("_copy2")), "second copies get _copy2 ids");
  assert.throws(() => ops.duplicatePage(s, "drivers", { newId: "nps" }), /already used/);
});

test("duplicate a question inside a page or a panel", () => {
  let s = ops.addQuestion(example, "drivers", { id: "box", type: "panel", questions: [{ id: "a", type: "open_text", title: "A" }, { id: "b", type: "open_text", title: "B", showIf: { question: "a", op: "answered" } }] });
  s = ops.duplicateQuestion(s, "box");
  const copy = allQuestions(s).find((q) => q.id === "box_copy") as Extract<typeof s.pages[number]["questions"][number], { type: "panel" }>;
  assert.deepEqual(copy.questions.map((q) => q.id), ["a_copy", "b_copy"]);
  assert.deepEqual(copy.questions[1]!.showIf, { question: "a_copy", op: "answered" }, "references inside the copy follow");
  s = ops.duplicateQuestion(s, "b", { newId: "b2" });
  assert.deepEqual(validateSurvey(s).errors, []);
});

test("translations by key", () => {
  const keys = ops.getTranslations(example, "si");
  assert.ok(keys.some((k) => k.key === "role.options.buyer" && k.translation === null));
  assert.ok(keys.some((k) => k.key === "welcome.title"));
  let s = ops.setTranslations(example, "si", { "survey.title": "අපි කොහොමද?", "role.options.buyer": "මිලදී ගන්නා" });
  assert.deepEqual(s.languages, ["en", "si"]);
  assert.deepEqual(s.title, { en: "How are we doing?", si: "අපි කොහොමද?" });
  assert.equal(ops.getTranslations(s, "si").find((k) => k.key === "role.options.buyer")?.translation, "මිලදී ගන්නා");
  s = ops.setTranslations(s, "en", { "survey.title": "How are we doing, really?" });
  assert.deepEqual(s.title, { en: "How are we doing, really?", si: "අපි කොහොමද?" });
  assert.throws(() => ops.setTranslations(s, "si", { "nope.title": "x" }), /Unknown text keys: nope.title/);
  const r = validateSurvey(s);
  assert.ok(r.ok);
  assert.ok(r.warnings.some((w) => w.message.includes("lack a translation")));
});

test("add_logic_rule refuses an id another rule already has (QA 1 Dec 2026)", () => {
  const rule = { if: { question: "nps", op: "answered" as const }, then: [{ type: "end" as const }] };
  const s = ops.addLogicRule(example, example.pages[0]!.id, { id: "dup", ...rule });
  for (const page of s.pages.map((p) => p.id)) assert.throws(() => ops.addLogicRule(s, page, { id: "dup", ...rule }), /already used/);
  const auto = ops.addLogicRule(s, example.pages[0]!.id, rule);
  const ids = auto.pages.flatMap((p) => (p.logic ?? []).map((r) => r.id));
  assert.equal(new Set(ids).size, ids.length, `rule ids stay unique: ${ids}`);
});
