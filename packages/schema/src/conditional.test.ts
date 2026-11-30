import assert from "node:assert/strict";
import { test } from "node:test";
import { choiceOptions, newContext, ops, run, validateSurvey, type Survey } from "./index.js";

const brands: Survey = {
  schemaVersion: 1,
  title: "Brands",
  pages: [
    {
      id: "p1",
      questions: [
        {
          id: "aware",
          type: "multiple_choice",
          title: "Which brands do you know?",
          required: true,
          selectAll: true,
          options: [
            { id: "acme", label: "Acme" },
            { id: "bolt", label: "Bolt" },
            { id: "core", label: "Core" },
          ],
        },
        { id: "country", type: "single_choice", title: "Country", options: [{ id: "lk", label: "Sri Lanka" }, { id: "in", label: "India" }] },
      ],
    },
    {
      id: "p2",
      questions: [
        {
          id: "fav",
          type: "single_choice",
          title: "Favourite?",
          required: true,
          optionsFrom: { question: "aware" },
          options: [
            { id: "none", label: "None of them" },
            { id: "local", label: "A local brand", showIf: { question: "country", op: "equals", value: "lk" } },
          ],
        },
        { id: "never", type: "multiple_choice", title: "Brands you'd try", optionsFrom: { question: "aware", mode: "unselected" }, options: [] },
        {
          id: "why",
          type: "open_text",
          title: "Why?",
          requiredIf: { question: "fav", op: "notEquals", value: "none" },
          allowComment: true,
        },
        {
          id: "segment",
          type: "single_choice",
          title: "Segment",
          enableIf: { hidden: "admin", op: "equals", value: "yes" },
          defaultValue: "retail",
          options: [{ id: "retail", label: "Retail" }, { id: "b2b", label: "B2B" }],
        },
      ],
    },
  ],
  hiddenFields: [{ id: "admin" }],
};

test("carry-forward options follow the earlier answer", () => {
  assert.deepEqual(validateSurvey(brands).errors, []);
  const ctx = newContext(brands, { answers: { aware: ["acme", "core"], country: "in" } });
  assert.deepEqual(choiceOptions(brands, brands.pages[1]!.questions[0] as never, ctx).map((o) => o.id), ["acme", "core", "none"]);
  assert.deepEqual(choiceOptions(brands, brands.pages[1]!.questions[1] as never, ctx).map((o) => o.id), ["bolt"]);
  // Without a context every possible option is listed (exports, labels).
  assert.deepEqual(choiceOptions(brands, brands.pages[1]!.questions[0] as never).map((o) => o.id), ["acme", "bolt", "core", "none", "local"]);

  const bad = run(brands, { answers: { aware: ["acme"], fav: "bolt" } });
  assert.equal(bad.finished, false, "an option that wasn't carried forward can't be chosen");
  assert.equal(run(brands, { answers: { aware: ["acme"], country: "in", fav: "local", why: "x" } }).issues[0]?.message, "Unknown option", "hidden option");
  assert.ok(run(brands, { answers: { aware: ["acme"], country: "lk", fav: "local", why: "x" } }).finished);
});

test("requiredIf, enableIf and defaultValue", () => {
  const needWhy = run(brands, { answers: { aware: ["acme"], fav: "acme" } });
  assert.equal(needWhy.issues[0]?.questionId, "why");
  assert.ok(run(brands, { answers: { aware: ["acme"], fav: "none" } }).finished, "why is optional for 'none'");

  // A respondent can't change a disabled question; the default is stored.
  const forged = run(brands, { answers: { aware: ["acme"], fav: "none", segment: "b2b" } });
  assert.equal(forged.answers.segment, "retail");
  assert.deepEqual(forged.unreachable, ["segment"]);
  const admin = run(brands, { answers: { aware: ["acme"], fav: "none", segment: "b2b" }, hidden: { admin: "yes" } });
  assert.equal(admin.answers.segment, "b2b");
});

test("validation of carry-forward, option conditions and defaults", () => {
  let s = ops.updateQuestion(brands, "never", { optionsFrom: { question: "why" } });
  s = ops.updateQuestion(s, "segment", { defaultValue: "wholesale" });
  s = ops.updateQuestion(s, "fav", { options: [{ id: "x", label: "X", showIf: { question: "why", op: "answered" } }] });
  s = ops.updateQuestion(s, "country", { optionsFrom: { question: "fav" } });
  const msgs = validateSurvey(s).errors.map((e) => `${e.path} ${e.message}`);
  assert.ok(msgs.some((m) => m.includes("'why' has no options")));
  assert.ok(msgs.some((m) => m.includes("defaultValue doesn't fit 'segment'")));
  assert.ok(msgs.some((m) => m.includes("options[0].showIf") && m.includes("not answered yet")));
  assert.ok(msgs.some((m) => m.includes("'fav' comes after this question")));
  const tooFew = ops.updateQuestion(brands, "country", { options: [{ id: "lk", label: "LK" }] });
  assert.ok(validateSurvey(tooFew).errors.some((e) => e.message.includes("needs at least 2 options")));
});

test("setAnswer pre-fills a later question; option enableIf blocks picking it", () => {
  let s = ops.addPage(brands, { id: "p3", questions: [{ id: "ship_country", type: "single_choice", title: "Ship to", options: [{ id: "lk", label: "Sri Lanka" }, { id: "in", label: "India", enableIf: { question: "country", op: "equals", value: "in" } }] }] });
  s = ops.addLogicRule(s, "p1", { if: { question: "country", op: "answered" }, then: [{ type: "setAnswer", question: "ship_country", expr: "{q.country}" }] });
  assert.deepEqual(validateSurvey(s).errors, []);
  const base = { aware: ["acme"], fav: "none" };
  assert.equal(run(s, { answers: { ...base, country: "lk" } }).answers.ship_country, "lk", "copied when the respondent leaves it");
  assert.equal(run(s, { answers: { ...base, country: "in", ship_country: "lk" } }).answers.ship_country, "lk", "the respondent's own answer wins");
  assert.equal(run(s, { answers: { ...base, country: "lk", ship_country: "in" } }).issues[0]?.message, "Unknown option", "disabled option can't be picked");
  assert.match(ops.outline(s), /prefill ship_country/);

  const back = ops.addLogicRule(s, "p3", { if: { question: "fav", op: "answered" }, then: [{ type: "setAnswer", question: "why", value: "x" }] });
  assert.ok(validateSurvey(back).errors.some((e) => e.message.includes("setAnswer must fill a question on a later page")));
});
