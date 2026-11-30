import assert from "node:assert/strict";
import { test } from "node:test";
import { isCorrect, optionOrder, ops, pageOrder, run, shuffle, validateSurvey, type Survey } from "./index.js";

const quiz: Survey = {
  schemaVersion: 1,
  title: "Capitals quiz",
  settings: { quiz: { passPercent: 60 }, timeLimitSeconds: 600 },
  pages: [
    {
      id: "q1",
      timeLimitSeconds: 30,
      questions: [
        { id: "lk", type: "single_choice", title: "Capital of Sri Lanka?", required: true, correctAnswer: "kotte", points: 2, randomize: true, options: [{ id: "colombo", label: "Colombo" }, { id: "kotte", label: "Sri Jayawardenepura Kotte" }, { id: "kandy", label: "Kandy" }, { id: "none", label: "None of these", fixed: true }] },
      ],
    },
    { id: "q2", randomGroup: "g", questions: [{ id: "isl", type: "multiple_choice", title: "Islands?", correctAnswer: ["lk", "mv"], options: [{ id: "lk", label: "Sri Lanka" }, { id: "mv", label: "Maldives" }, { id: "np", label: "Nepal" }] }] },
    { id: "q3", randomGroup: "g", questions: [{ id: "order", type: "ranking", title: "Largest first", correctAnswer: ["in", "lk", "mv"], options: [{ id: "lk", label: "Sri Lanka" }, { id: "in", label: "India" }, { id: "mv", label: "Maldives" }] }] },
    { id: "q4", randomGroup: "g", questions: [{ id: "name", type: "open_text", title: "Who wrote it?", correctAnswer: "Martin Wickramasinghe" }] },
    { id: "result", questions: [{ id: "show", type: "statement", title: "You scored {{quiz.score}} of {{quiz.maxScore}}" }] },
  ],
  endings: [{ id: "pass", title: "Passed!" }, { id: "fail", title: "Try again" }],
};
quiz.pages[3]!.logic = [];
quiz.pages[4]!.logic = [{ id: "failed", if: { expr: "not {quiz.passed}" }, then: [{ type: "end", ending: "fail" }] }];

test("seeded shuffles are stable and respect fixed items", () => {
  const a = shuffle([1, 2, 3, 4, 5, 6], "seed-1");
  assert.deepEqual(a, shuffle([1, 2, 3, 4, 5, 6], "seed-1"));
  assert.deepEqual([...a].sort(), [1, 2, 3, 4, 5, 6]);
  const opts = (quiz.pages[0]!.questions[0] as { options: { id: string; fixed?: boolean }[] }).options;
  for (const seed of ["a", "b", "c", "d"]) assert.equal(optionOrder({ id: "lk", randomize: true }, opts, seed).at(-1)!.id, "none");
  const orders = new Set(["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"].map((seed) => pageOrder(quiz, seed).map((p) => p.id).join(",")));
  assert.ok(orders.size > 1, "group pages are shuffled");
  for (const o of orders) assert.match(o, /^q1,q\d,q\d,q\d,result$/, "only the group moves");
});

test("quiz scoring, pass mark and quiz piping/logic", () => {
  assert.deepEqual(validateSurvey(quiz).errors, []);
  const good = run(quiz, { answers: { lk: "kotte", isl: ["mv", "lk"], order: ["in", "lk", "mv"], name: " martin wickramasinghe " }, seed: "x" });
  assert.deepEqual([good.quiz?.score, good.quiz?.maxScore, good.quiz?.percent, good.quiz?.passed], [5, 5, 100, true]);
  assert.equal(good.ending, "pass");
  assert.equal(good.path.length, 5);
  const bad = run(quiz, { answers: { lk: "colombo", isl: ["lk"], order: ["lk", "in", "mv"], name: "x" } });
  assert.deepEqual([bad.quiz?.score, bad.quiz?.correct, bad.quiz?.passed], [0, 0, false]);
  assert.equal(bad.ending, "fail");
  assert.ok(isCorrect({ r1: "a", r2: "b" }, { r1: "a", r2: "b" }));
  assert.ok(!isCorrect({ r1: "a" }, { r1: "a", r2: "b" }));
});

test("time limits: a timed-out page skips required checks; the survey limit completes the run", () => {
  const late = run(quiz, { answers: {}, timings: { q1: 31 } });
  assert.ok(late.finished);
  assert.equal(late.timedOut, "page");
  const stillChecked = run(quiz, { answers: { lk: "paris" }, timings: { q1: 31 } });
  assert.equal(stillChecked.finished, false, "given answers are still checked");
  const over = run(quiz, { answers: { lk: "kotte", isl: ["lk"] }, timings: { q1: 20, q2: 600 } });
  assert.equal(over.timedOut, "survey");
  assert.equal(over.ending, "pass", "default ending when the survey time is up");
  assert.ok(over.path.length < 5);
});

test("validation of random groups, correct answers and quiz references", () => {
  let s = ops.addLogicRule(quiz, "q2", { if: { question: "isl", op: "answered" }, then: [{ type: "jumpTo", page: "q4" }] });
  s = ops.addLogicRule(s, "q1", { if: { question: "lk", op: "answered" }, then: [{ type: "jumpTo", page: "q3" }] });
  s = ops.updatePage(s, "result", { randomGroup: "g" } as never);
  s = ops.updateQuestion(s, "lk", { correctAnswer: "paris" });
  s = ops.updateQuestion(s, "show", { title: "{{quiz.grade}}" });
  const r = validateSurvey(s);
  const msgs = r.errors.map((e) => e.message);
  assert.ok(msgs.some((m) => m.includes("can only jump past the group's last page")));
  assert.ok(msgs.some((m) => m.includes("must be next to each other")) === false, "result joins the group as a neighbour");
  assert.ok(msgs.some((m) => m.includes("correctAnswer doesn't fit 'lk'")));
  assert.ok(msgs.some((m) => m.includes("Unknown quiz field 'grade'")));
  assert.ok(r.warnings.some((w) => w.message.includes("goes to the start of the group")));
  const split = ops.updatePage(quiz, "result", { randomGroup: "g2" } as never);
  assert.ok(validateSurvey(ops.updatePage(split, "q1", { randomGroup: "g2" } as never)).errors.some((e) => e.message.includes("must be next to each other")));
});
