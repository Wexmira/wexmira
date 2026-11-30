import assert from "node:assert/strict";
import { test } from "node:test";
import { OpError, allQuestions, ops, run, validateSurvey, type Survey } from "./index.js";

const family: Survey = {
  schemaVersion: 1,
  title: "Family",
  pages: [
    {
      id: "p1",
      questions: [
        { id: "has_kids", type: "boolean", title: "Do you have children?", required: true },
        {
          id: "about_you",
          type: "panel",
          title: "About you",
          questions: [
            { id: "name", type: "open_text", title: "Name", required: true },
            { id: "city", type: "dropdown", title: "City", options: [{ id: "col", label: "Colombo" }, { id: "kdy", label: "Kandy" }], showIf: { question: "name", op: "answered" } },
          ],
        },
        {
          id: "work",
          type: "panel",
          title: "Work",
          showIf: { question: "has_kids", op: "equals", value: false },
          questions: [{ id: "job", type: "open_text", title: "Job", required: true }],
        },
      ],
    },
    {
      id: "p2",
      showIf: { question: "has_kids", op: "equals", value: true },
      questions: [
        {
          id: "kids",
          type: "dynamic_panel",
          title: "Your children",
          required: true,
          minPanels: 1,
          maxPanels: 4,
          panelTitle: "Child {{panel.index}}",
          template: [
            { id: "kid_age", type: "open_text", inputType: "number", title: "Age", required: true },
            { id: "school", type: "single_choice", title: "School type", required: true, showIf: { question: "kid_age", op: "gte", value: 5 }, options: [{ id: "public", label: "Public" }, { id: "private", label: "Private" }] },
            { id: "grade", type: "expression", title: "Grade", expression: "iif({q.kid_age} >= 5, {q.kid_age} - 5, 0)" },
          ],
        },
        { id: "eldest", type: "expression", title: "Eldest", expression: "max(pluck({q.kids}, 'kid_age'))" },
      ],
      logic: [{ id: "school_age", if: { expr: "max(pluck({q.kids}, 'kid_age')) >= 5" }, then: [{ type: "jumpTo", page: "p3" }] }],
    },
    { id: "p_small", questions: [{ id: "daycare", type: "boolean", title: "Use daycare?" }] },
    { id: "p3", questions: [{ id: "done", type: "statement", title: "Thanks" }] },
  ],
};

test("panels: questions are ordinary questions; a hidden panel hides all of them", () => {
  assert.deepEqual(validateSurvey(family).errors, []);
  assert.deepEqual(
    allQuestions(family).map((q) => q.id),
    ["has_kids", "about_you", "name", "city", "work", "job", "kids", "eldest", "daycare", "done"],
  );
  const r = run(family, { answers: { has_kids: false, name: "Ann", city: "kdy", job: "Nurse" } });
  assert.ok(r.finished);
  assert.deepEqual(r.path, ["p1", "p_small", "p3"]);
  assert.equal(r.answers.city, "kdy");
  const missingJob = run(family, { answers: { has_kids: false, name: "Ann" } });
  assert.equal(missingJob.issues[0]?.questionId, "job");
  const parent = run(family, { answers: { has_kids: true, name: "Ann", job: "ignored", kids: [{ kid_age: 3 }] } });
  assert.deepEqual(parent.unreachable, ["job"], "questions in a hidden panel are dropped");
});

test("dynamic panels: per-entry logic, computed fields and validation", () => {
  const r = run(family, {
    answers: {
      has_kids: true,
      name: "Ann",
      kids: [
        { kid_age: 9, school: "public", grade: 99 },
        { kid_age: 2, school: "private" },
      ],
    },
  });
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.answers.kids, [{ kid_age: 9, school: "public", grade: 4 }, { kid_age: 2, grade: 0 }], "hidden entry answers dropped, expressions computed");
  assert.equal(r.answers.eldest, 9);
  assert.deepEqual(r.path, ["p1", "p2", "p3"]);

  const msg = (kids: unknown) => run(family, { answers: { has_kids: true, name: "A", kids: kids as never } }).issues[0]?.message;
  assert.match(msg([]) ?? "", /required/);
  assert.match(msg([{ kid_age: 7 }]) ?? "", /Entry 1, School type: This question is required/);
  assert.match(msg([{ kid_age: 1 }, { kid_age: 1 }, { kid_age: 1 }, { kid_age: 1 }, { kid_age: 1 }]) ?? "", /At most 4 entries/);
  assert.match(msg([{ kid_age: 1, shoe: 3 }]) ?? "", /unknown question shoe/);
});

test("validation: template questions are scoped to their entry", () => {
  let s = ops.setShowIf(family, "daycare", { question: "kid_age", op: "lt", value: 5 });
  s = ops.updateQuestion(s, "kid_age", { showIf: { question: "school", op: "answered" } });
  s = ops.updateQuestion(s, "school", { allowOther: true });
  const msgs = validateSurvey(s).errors.map((e) => `${e.path}: ${e.message}`);
  assert.ok(msgs.some((m) => m.includes("'kid_age' is inside dynamic panel 'kids'") && m.includes("pluck({q.kids}, 'kid_age')")));
  assert.ok(msgs.some((m) => m.includes("template[0].showIf") && m.includes("comes later in the dynamic panel entry")));
  assert.ok(msgs.some((m) => m.includes("allowOther is not supported inside dynamic panels")));
  assert.ok(validateSurvey(ops.addQuestion(family, "kids", { id: "name", type: "open_text", title: "Dup" })).errors.some((e) => e.message.includes("Duplicate id 'name'")));
});

test("ops work inside panels and templates; panels don't nest", () => {
  let s = ops.addQuestion(family, "about_you", { id: "phone", type: "open_text", inputType: "phone", title: "Phone" }, 1);
  s = ops.addQuestion(s, "kids", { id: "kid_name", type: "open_text", title: "Name" }, 0);
  s = ops.updateQuestion(s, "phone", { required: true });
  s = ops.moveQuestion(s, "city", "p_small");
  s = ops.renameId(s, "kid_age", "age");
  assert.deepEqual(validateSurvey(s).errors, []);
  assert.match(ops.outline(s), /      - phone \(open_text\)\*: Phone/);
  assert.match(ops.outline(s), /per entry - kid_name/);
  const json = JSON.stringify(s);
  assert.ok(json.includes("pluck({q.kids}, 'age')") && json.includes("iif({q.age} >= 5"), "renameId rewrites expressions");
  assert.deepEqual(ops.listLogic(s).showIf.find((x) => x.target === "school")?.condition, { question: "age", op: "gte", value: 5 });
  assert.throws(() => ops.addQuestion(s, "about_you", { id: "inner", type: "panel", questions: [{ id: "x", type: "statement", title: "x" }] }), OpError);
  assert.throws(() => ops.removeQuestion(s, "job"), /only item in panel 'work'/);
  assert.throws(() => ops.moveQuestion(s, "work", "kids"), /don't nest/);
});
