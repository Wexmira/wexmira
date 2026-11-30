import assert from "node:assert/strict";
import { test } from "node:test";
import { evalExpr, ExprError, exprScope, newContext, ops, parseExpr, run, validateSurvey, type ExprScope, type Survey } from "./index.js";

const scope = (answers: Record<string, unknown>, vars: Record<string, unknown> = {}, hidden: Record<string, string> = {}): ExprScope => ({
  get: (kind, id) => (kind === "q" ? answers[id] : kind === "var" ? vars[id] : kind === "hidden" ? hidden[id] : undefined),
  getAuto: (id) => answers[id] ?? vars[id] ?? hidden[id],
  now: new Date("2026-11-30T12:00:00Z"),
});

test("expressions: arithmetic, precedence, comparison and logic", () => {
  const s = scope({ price: 12.5, qty: 4, name: "Ann", multi: ["a", "b"] }, { base: 10 });
  assert.equal(evalExpr("{q.price} * {q.qty} + {var.base}", s), 60);
  assert.equal(evalExpr("({q.qty} + 1) * 2 - -1", s), 11);
  assert.equal(evalExpr("{q.qty} >= 4 and not ({q.price} > 20) && {q.name} = 'ann'", s), true);
  assert.equal(evalExpr("{q.qty} % 3 == 1 or false", s), true);
  assert.equal(evalExpr("'Hi ' + {q.name}", s), "Hi Ann");
  assert.equal(evalExpr("{qty} + {base}", s), 14, "bare refs resolve to questions, then variables");
  assert.equal(evalExpr("count({q.multi}) == 2 and contains({q.multi}, 'b')", s), true);
  assert.equal(evalExpr("{q.multi} == ['b', 'a']", s), true);
});

test("expressions: empty values, functions and dates", () => {
  const s = scope({ a: 5, birthday: "2000-12-01", kids: [{ age: 4 }, { age: 9 }], m: { r1: "c2" } });
  assert.equal(evalExpr("{q.a} + {q.missing}", s), null, "arithmetic with an empty value is empty");
  assert.equal(evalExpr("sum({q.a}, {q.missing}, [1, 2])", s), 8);
  assert.equal(evalExpr("{q.missing} == null and isEmpty({q.missing}) and ({q.missing} < 3) == false", s), true);
  assert.equal(evalExpr("iif({q.a} > 3, 'big', 1 / 0)", s), "big");
  assert.equal(evalExpr("round(avg(1, 2, 2), 2)", s), 1.67);
  assert.equal(evalExpr("age({q.birthday})", s), 25);
  assert.equal(evalExpr("dateDiff('2026-01-01', today(), 'days')", s), 333);
  assert.equal(evalExpr("sum(pluck({q.kids}, 'age'))", s), 13);
  assert.equal(evalExpr("{q.kids.1.age} + 0", s), 9);
  assert.equal(evalExpr("{q.m.r1}", s), "c2");
  assert.equal(evalExpr("{q.a} / 0", s), null);
});

test("expressions: syntax errors carry a position", () => {
  assert.throws(() => parseExpr("{q.a} +"), ExprError);
  assert.throws(() => parseExpr("foo({q.a})"), /Unknown function 'foo'/);
  assert.throws(() => parseExpr("nps > 3"), /braces/);
  assert.throws(() => parseExpr("iif(1, 2)"), /takes 3 arguments/);
  assert.equal(evalExpr("((", scope({})), null, "evalExpr never throws");
});

const shop: Survey = {
  schemaVersion: 1,
  title: "Order",
  variables: [
    { id: "total", type: "number", expression: "{q.price} * {q.qty}" },
    { id: "tier", type: "text", expression: "iif({var.total} >= 100, 'gold', 'basic')" },
  ],
  pages: [
    {
      id: "p1",
      questions: [
        { id: "price", type: "open_text", inputType: "number", title: "Price", required: true },
        {
          id: "qty",
          type: "open_text",
          inputType: "number",
          title: "Quantity",
          required: true,
          validators: [{ expr: "{q.qty} <= 10 or {q.price} < 5", message: "At most 10 of an item over 5" }],
        },
      ],
      logic: [{ id: "big", if: { expr: "{var.total} >= 100" }, then: [{ type: "jumpTo", page: "p3" }] }],
    },
    { id: "p2", questions: [{ id: "why_small", type: "open_text", title: "Why only {{var.total}}?" }] },
    { id: "p3", questions: [{ id: "gift", type: "boolean", title: "Gift wrap?", showIf: { variable: "tier", op: "equals", value: "gold" } }] },
  ],
};

test("calculated values drive branching, display logic and validators", () => {
  assert.deepEqual(validateSurvey(shop).errors, []);
  const big = run(shop, { answers: { price: 25, qty: 4, gift: true } });
  assert.deepEqual(big.path, ["p1", "p3"]);
  assert.equal(big.variables.total, 100);
  assert.equal(big.variables.tier, "gold");
  assert.deepEqual(big.unreachable, []);

  const small = run(shop, { answers: { price: 2, qty: 3, why_small: "budget", gift: true } });
  assert.deepEqual(small.path, ["p1", "p2", "p3"]);
  assert.deepEqual(small.unreachable, ["gift"], "hidden question's answer is dropped");

  const tooMany = run(shop, { answers: { price: 25, qty: 11 } });
  assert.equal(tooMany.finished, false);
  assert.equal(tooMany.issues[0]?.message, "At most 10 of an item over 5");
});

test("answers to skipped pages never influence logic", () => {
  // why_small is on a page the big order skips; a forged answer must not count.
  const s = ops.upsertQuota(shop, { id: "q_why", limit: 1, when: { question: "why_small", op: "answered" } });
  const r = run(s, { answers: { price: 50, qty: 2, why_small: "forged" } });
  assert.deepEqual(r.quotas, []);
  assert.deepEqual(r.unreachable, ["why_small"]);
});

test("setVariable with expr, and expression validation errors", () => {
  let s = ops.upsertVariable(shop, { id: "bonus", type: "number" });
  s = ops.addLogicRule(s, "p1", { if: { question: "qty", op: "gt", value: 1 }, then: [{ type: "setVariable", variable: "bonus", expr: "{q.qty} * 2" }] }, 0);
  assert.equal(run(s, { answers: { price: 1, qty: 3 } }).variables.bonus, 6);

  const bad = ops.addLogicRule(s, "p1", {
    if: { expr: "{q.gift} == true or {q.nope} > 1 or {var.ghost}" },
    then: [{ type: "setVariable", variable: "total", value: 1 }],
  });
  const msgs = validateSurvey(ops.updateQuestion(bad, "qty", { validators: [{ expr: "{q.qty} >", message: "x" }] })).errors.map((e) => e.message);
  assert.ok(msgs.some((m) => m.includes("{q.gift}, which is not answered yet")));
  assert.ok(msgs.some((m) => m.includes("unknown question {q.nope}")));
  assert.ok(msgs.some((m) => m.includes("unknown variable {var.ghost}")));
  assert.ok(msgs.some((m) => m.includes("'total' is calculated")));
  assert.ok(msgs.some((m) => m.startsWith("Expression error")));
});

test("today() and age() use the survey's time zone, not UTC (QA 1 Dec 2026)", () => {
  // 30 Nov 19:43 UTC is already 1 Dec 01:13 in Colombo
  const at = (tz?: string): ExprScope => ({ ...scope({ birthday: "2000-12-01" }), now: new Date("2026-11-30T19:43:00Z"), ...(tz ? { timeZone: tz } : {}) });
  assert.equal(evalExpr("today()", at("Asia/Colombo")), "2026-12-01");
  assert.equal(evalExpr("today(-1)", at("Asia/Colombo")), "2026-11-30");
  assert.equal(evalExpr("age({q.birthday})", at("Asia/Colombo")), 26, "the birthday has started in Colombo");
  assert.equal(evalExpr("today()", at("UTC")), "2026-11-30");
  assert.equal(evalExpr("age({q.birthday})", at("America/New_York")), 25);
  const s: Survey = { schemaVersion: 1, title: "T", settings: { timeZone: "Asia/Colombo" }, pages: [{ id: "p", questions: [{ id: "x", type: "open_text", title: "x" }] }] };
  assert.ok(validateSurvey(s).ok, "settings.timeZone is valid");
  assert.equal(validateSurvey({ ...s, settings: { timeZone: "Mars/Olympus" } }).ok, false, "an unknown zone is refused");
  const ctx = newContext(s, { now: new Date("2026-11-30T19:43:00Z") });
  assert.equal(evalExpr("today()", exprScope(ctx)), "2026-12-01", "the engine passes the survey's zone to expressions");
});

test("round() rounds the decimal digits as written (QA 1 Dec 2026)", () => {
  const s = scope({});
  assert.equal(evalExpr("round(1.005, 2)", s), 1.01);
  assert.equal(evalExpr("round(2.675, 2)", s), 2.68);
  assert.equal(evalExpr("round(-1.005, 2)", s), -1.01);
  assert.equal(evalExpr("round(-0.001, 2)", s), 0);
  assert.equal(evalExpr("round(1234.5)", s), 1235);
  assert.equal(evalExpr("round(1250, -2)", s), 1300);
  assert.equal(evalExpr("round(1e21, 2)", s), 1e21);
  assert.equal(evalExpr("round(0.000001234, 8)", s), 0.00000123);
});
