import assert from "node:assert/strict";
import { test } from "node:test";
import { compareSurveys, sameSurvey, type Survey } from "./index.js";

const v1: Survey = {
  schemaVersion: 1,
  title: "CX",
  pages: [
    {
      id: "p1",
      title: "About you",
      questions: [
        { id: "nps", type: "nps", title: "How likely are you to recommend us?", required: true },
        { id: "why", type: "open_text", title: "Why?" },
        { id: "age", type: "open_text", title: "Age" },
      ],
    },
    { id: "p2", questions: [{ id: "city", type: "dropdown", title: "City", options: [{ id: "col", label: "Colombo" }] }] },
  ],
  endings: [{ id: "thanks", title: "Thank you" }],
};

const clone = (s: Survey): Survey => JSON.parse(JSON.stringify(s));

test("diff: identical documents (key order ignored) are the same", () => {
  const b = clone(v1);
  b.pages[0]!.questions[0] = { title: "How likely are you to recommend us?", required: true, type: "nps", id: "nps" } as never;
  assert.equal(sameSurvey(v1, b), true);
  assert.deepEqual(compareSurveys(v1, b).summary, { added: 0, removed: 0, changed: 0, moved: 0 });
});

test("diff: added, removed, changed and moved questions with their fields", () => {
  const b = clone(v1);
  b.title = "CX 2027";
  b.pages[0]!.questions = [
    { id: "age", type: "open_text", title: "Age" },
    { id: "nps", type: "nps", title: "How likely are you to recommend Wexmira?", required: true },
  ];
  b.pages[1]!.questions.push({ id: "why", type: "open_text", title: "Why?" }, { id: "email", type: "open_text", title: "Email" });
  (b.pages[1]!.questions[0] as { options: unknown[] }).options.push({ id: "kdy", label: "Kandy" });
  b.endings = [{ id: "thanks", title: "Thanks a lot" }, { id: "screen", kind: "screenout", title: "Sorry" }];
  b.settings = { progressBar: true } as never;
  const d = compareSurveys(v1, b);
  const find = (area: string, id: string | undefined, change: string) => d.changes.find((c) => c.area === area && c.id === id && c.change === change);

  assert.deepEqual(find("survey", undefined, "changed")?.fields, [{ path: "title", before: "CX", after: "CX 2027" }]);
  assert.deepEqual(find("question", "nps", "changed")?.fields, [{ path: "title", before: "How likely are you to recommend us?", after: "How likely are you to recommend Wexmira?" }]);
  assert.equal(find("question", "why", "moved")?.from, "p1");
  assert.equal(find("question", "why", "moved")?.to, "p2");
  assert.ok(find("question", "email", "added"));
  assert.equal(find("question", "city", "changed")?.fields?.[0]?.path, "options");
  // age went from 3rd to 1st on p1: exactly one of the two common questions counts as moved.
  assert.equal(d.changes.filter((c) => c.area === "question" && c.change === "moved" && c.from?.startsWith("p1,")).length, 1);
  assert.ok(find("ending", "screen", "added"));
  assert.deepEqual(find("ending", "thanks", "changed")?.fields, [{ path: "title", before: "Thank you", after: "Thanks a lot" }]);
  assert.equal(find("settings", undefined, "added")?.fields?.[0]?.path, "progressBar");
  assert.equal(d.same, false);
  assert.equal(d.summary.added, 3);
});

test("diff: removed page and its questions, reordered pages, long values cut", () => {
  const b = clone(v1);
  b.pages = [b.pages[1]!, { id: "p3", questions: [{ id: "note", type: "open_text", title: "x".repeat(1000) }] }];
  const d = compareSurveys(v1, b);
  assert.ok(d.changes.find((c) => c.area === "page" && c.id === "p1" && c.change === "removed"));
  for (const id of ["nps", "why", "age"]) assert.ok(d.changes.find((c) => c.area === "question" && c.id === id && c.change === "removed"));
  const c = compareSurveys(b, { ...b, pages: [{ ...b.pages[1]!, questions: [{ id: "note", type: "open_text", title: "y".repeat(1000) }] }, b.pages[0]!] });
  assert.ok(c.changes.find((x) => x.area === "page" && x.change === "moved"));
  const long = c.changes.find((x) => x.id === "note" && x.change === "changed")!.fields![0]!;
  assert.match(String(long.after), /… \(1002 characters\)$/);
});
