import assert from "node:assert/strict";
import { test } from "node:test";
import { allQuestions, importSurveyJs, run, validateSurvey } from "./index.js";

// A SurveyJS-format file as people export it from their tools (public JSON format).
const sjs = {
  title: { default: "Customer survey", si: "පාරිභෝගික සමීක්ෂණය" },
  locale: "en",
  firstPageIsStarted: true,
  startSurveyText: "Begin",
  showProgressBar: "top",
  completedHtml: "<h3>Thank you!</h3><p>We read every answer.</p>",
  completedHtmlOnCondition: [{ expression: "{nps} >= 9", html: "<p>Thanks, promoter!</p>" }],
  calculatedValues: [{ name: "total", expression: "{price} * {qty}" }],
  triggers: [
    { type: "complete", expression: "{plan} = 'none'" },
    { type: "setvalue", expression: "{nps} > 1", setToName: "x", setValue: 1 },
  ],
  pages: [
    { name: "start", elements: [{ type: "html", name: "intro", html: "<p>It takes <b>2 minutes</b>.</p>" }] },
    {
      name: "about",
      elements: [
        { type: "radiogroup", name: "plan", title: "Your plan?", isRequired: true, choices: [{ value: "free", text: "Free" }, { value: "Pro plan", text: "Pro" }, "none"], showOtherItem: true },
        { type: "checkbox", name: "features", title: "Features used", choices: [1, 2, 3], showNoneItem: true, showSelectAllItem: true, choicesOrder: "random", visibleIf: "{plan} anyof ['free', 'Pro plan']" },
        { type: "text", name: "price", inputType: "number", title: "Price", validators: [{ type: "numeric", minValue: 0 }] },
        { type: "text", name: "qty", inputType: "number", title: "Quantity", enableIf: "{price} notempty" },
        { type: "text", name: "email", title: "Email for {plan}", validators: [{ type: "email" }], requiredIf: "{plan} = 'Pro plan' and {features} contains 2" },
      ],
    },
    {
      name: "loyalty",
      visibleIf: "{plan} != 'none'",
      elements: [
        { type: "rating", name: "nps", title: "Recommend us?", rateMin: 0, rateMax: 10, minRateDescription: "Never", maxRateDescription: "Surely", isRequired: true },
        {
          type: "panel",
          name: "extra",
          title: "More",
          elements: [
            { type: "comment", name: "why", title: "Why?", visibleIf: "{nps} <= 6" },
            { type: "boolean", name: "contact", title: "May we contact you?" },
          ],
        },
        { type: "matrix", name: "attrs", title: "Rate us", columns: [{ value: 1, text: "Bad" }, { value: 2, text: "OK" }, { value: 3, text: "Good" }], rows: ["speed", "price"] },
        {
          type: "paneldynamic",
          name: "kids",
          title: "Children",
          templateTitle: "Child #{panelIndex}",
          maxPanelCount: 3,
          templateElements: [
            { type: "text", name: "age", inputType: "number", title: "Age" },
            { type: "dropdown", name: "school", title: "School", choices: ["public", "private"], visibleIf: "{panel.age} >= 5" },
          ],
        },
        { type: "expression", name: "cost", title: "Cost", expression: "iif({total} > 100, 'high', 'low')" },
        { type: "weirdwidget", name: "w" },
        { type: "text", name: "fx", title: "x", visibleIf: "isContainerReady('a')" },
      ],
    },
  ],
};

test("imports a SurveyJS JSON file into a valid Wexmira survey", () => {
  const { survey, warnings } = importSurveyJs(sjs, { id: "imported" });
  assert.deepEqual(validateSurvey(survey).errors, []);
  assert.deepEqual(survey.title, { en: "Customer survey", si: "පාරිභෝගික සමීක්ෂණය" });
  assert.deepEqual(survey.languages, ["en", "si"]);
  assert.equal(survey.welcome?.buttonLabel, "Begin");
  assert.match(String(survey.welcome?.message), /It takes 2 minutes\./);
  assert.deepEqual(survey.pages.map((p) => p.id), ["about", "loyalty"]);

  const q = Object.fromEntries(allQuestions(survey).map((x) => [x.id, x as Record<string, any>]));
  assert.deepEqual(q.plan!.options.map((o: { id: string }) => o.id), ["free", "Pro_plan", "none"]);
  assert.equal(q.plan!.allowOther, true);
  assert.deepEqual(q.features!.options.map((o: { id: string; value?: number }) => [o.id, o.value]), [["o1", 1], ["o2", 2], ["o3", 3], ["none", undefined]]);
  assert.deepEqual(q.features!.showIf, { question: "plan", op: "includesAny", value: ["free", "Pro_plan"] }, "choice values map to option ids");
  assert.deepEqual(q.email!.requiredIf, { all: [{ question: "plan", op: "equals", value: "Pro_plan" }, { question: "features", op: "contains", value: "o2" }] });
  assert.deepEqual(q.qty!.enableIf, { question: "price", op: "answered" });
  assert.equal(q.email!.title, "Email for {{q.plan}}");
  assert.equal(q.nps!.type, "rating");
  assert.equal(q.nps!.min, 0);
  assert.equal(q.nps!.max, 10);
  assert.equal(q.extra!.type, "panel");
  assert.equal(q.kids!.type, "dynamic_panel");
  assert.equal(q.kids!.panelTitle, "Child #{{panel.index}}");
  assert.deepEqual(q.kids!.template[1].showIf, { question: "age", op: "gte", value: 5 });
  assert.equal(q.cost!.expression, "iif({var.total} > 100, 'high', 'low')");
  assert.equal(survey.variables?.[0]?.expression, "{q.price} * {q.qty}");

  assert.ok(warnings.some((w) => w.includes("weirdwidget")));
  assert.ok(warnings.some((w) => w.includes("isContainerReady")));
  assert.ok(warnings.some((w) => w.includes("'setvalue' triggers")));

  // The imported routing works: 'none' completes right after the first page,
  // promoters get the promoter ending.
  assert.deepEqual(run(survey, { answers: { plan: "none" } }).path, ["about"]);
  const promoter = run(survey, { answers: { plan: "free", nps: 10, price: 50, qty: 3 } });
  assert.equal(promoter.ending, survey.endings![1]!.id);
  assert.equal(promoter.answers.cost, "high");
});

test("rejects input that isn't a SurveyJS object", () => {
  assert.throws(() => importSurveyJs([]), /SurveyJS survey JSON object/);
  assert.throws(() => importSurveyJs({ pages: [{ elements: [{ type: "weird", name: "x" }] }] }), /No supported questions/);
});

test("copyvalue and setvalue triggers become pre-fills", () => {
  const { survey } = importSurveyJs({
    pages: [
      { name: "a", elements: [{ type: "text", name: "home", title: "Home city" }] },
      { name: "b", elements: [{ type: "text", name: "ship", title: "Ship to" }, { type: "boolean", name: "gift", title: "Gift?" }] },
    ],
    triggers: [
      { type: "copyvalue", expression: "{home} notempty", fromName: "home", setToName: "ship" },
      { type: "setvalue", expression: "{home} = 'Kandy'", setToName: "gift", setValue: true },
    ],
  });
  assert.deepEqual(validateSurvey(survey).errors, []);
  const r = run(survey, { answers: { home: "Kandy" } });
  assert.deepEqual([r.answers.ship, r.answers.gift], ["Kandy", true]);
});
