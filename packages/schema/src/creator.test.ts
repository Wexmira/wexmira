import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { QUESTION_TYPES, allQuestions, ops, validateSurvey, type Survey } from "./index.js";

const example = JSON.parse(readFileSync(new URL("../examples/cx-nps.json", import.meta.url), "utf8")) as Survey;

test("questionTemplate gives a valid question of every type (Creator toolbox)", () => {
  let s = example;
  for (const type of QUESTION_TYPES) {
    const q = ops.questionTemplate(s, type, { title: `A ${type}` });
    assert.equal(q.type, type);
    s = ops.addQuestion(s, "drivers", q);
  }
  assert.deepEqual(validateSurvey(s).errors, []);
  const ids = allQuestions(s).map((q) => q.id);
  assert.equal(new Set(ids).size, ids.length, "panel children get their own ids");
});

test("convertQuestion keeps what fits: texts and conditions, options between choice types, rows between matrices, panel <-> dynamic panel", () => {
  let s = ops.addQuestion(example, "drivers", { id: "pick", type: "single_choice", title: "Pick", required: true, showIf: { question: "nps", op: "answered" }, layout: "buttons", options: [{ id: "a", label: "A" }, { id: "b", label: "B", exclusive: true }] });
  s = ops.convertQuestion(s, "pick", "multiple_choice");
  let q = allQuestions(s).find((x) => x.id === "pick")!;
  assert.equal(q.type, "multiple_choice");
  assert.equal((q as { required?: boolean }).required, true);
  assert.deepEqual((q as { showIf?: unknown }).showIf, { question: "nps", op: "answered" });
  assert.ok(!("layout" in q), "single-choice-only field dropped");
  assert.deepEqual((q as { options: { id: string }[] }).options.map((o) => o.id), ["a", "b"]);
  s = ops.convertQuestion(s, "pick", "image_picker");
  q = allQuestions(s).find((x) => x.id === "pick")!;
  assert.ok((q as { options: { imageUrl?: string }[] }).options.every((o) => o.imageUrl?.startsWith("data:image/svg+xml")));
  s = ops.convertQuestion(s, "pick", "dropdown");
  assert.ok(!("imageUrl" in (allQuestions(s).find((x) => x.id === "pick") as { options: object[] }).options[0]!));
  s = ops.convertQuestion(s, "pick", "open_text");
  assert.ok(!("options" in allQuestions(s).find((x) => x.id === "pick")!));
  assert.deepEqual(validateSurvey(s).errors, []);

  s = ops.addQuestion(s, "drivers", { id: "mx", type: "matrix", title: "M", rows: [{ id: "r1", label: "R1" }], columns: [{ id: "c1", label: "1" }, { id: "c2", label: "2" }] });
  s = ops.convertQuestion(s, "mx", "matrix_dropdown");
  const md = allQuestions(s).find((x) => x.id === "mx") as { rows: { id: string }[]; columns: { cellType: string }[] };
  assert.deepEqual(md.rows.map((r) => r.id), ["r1"]);
  assert.equal(md.columns[0]!.cellType, "dropdown");

  s = ops.addQuestion(s, "drivers", { id: "box", type: "panel", questions: [{ id: "in1", type: "open_text", title: "In" }] });
  s = ops.convertQuestion(s, "box", "dynamic_panel");
  const dp = allQuestions(s).find((x) => x.id === "box") as { type: string; template: { id: string }[] };
  assert.equal(dp.type, "dynamic_panel");
  assert.deepEqual(dp.template.map((t) => t.id), ["in1"]);
  s = ops.convertQuestion(s, "box", "panel");
  assert.equal(allQuestions(s).find((x) => x.id === "box")!.type, "panel");
  assert.deepEqual(validateSurvey(s).errors, []);
  assert.throws(() => ops.convertQuestion(s, "box", "open_text"), /panel can only become/);
  assert.throws(() => ops.convertQuestion(s, "in1", "panel"), /can only become/);
  assert.throws(() => ops.convertQuestion(s, "pick", "nope" as never), /Unknown type/);
});
