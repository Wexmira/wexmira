import assert from "node:assert/strict";
import { test } from "node:test";
import { ops, run, surveyJsonSchema, validateAnswer, validateSurvey, type Question, type Survey } from "./index.js";

const img = (id: string) => ({ id, label: id.toUpperCase(), imageUrl: `https://img.test/${id}.png` });

export const household: Survey = {
  schemaVersion: 1,
  title: "Household",
  pages: [
    {
      id: "p1",
      questions: [
        { id: "logo", type: "image", imageUrl: "https://img.test/logo.png", alt: "Logo" },
        { id: "contact", type: "multiple_text", title: "Contact", items: [{ id: "name", label: "Name", required: true }, { id: "email", label: "Email", inputType: "email" }, { id: "age", label: "Age", inputType: "number" }] },
        { id: "tools", type: "tagbox", title: "Tools you use", options: [{ id: "excel", label: "Excel" }, { id: "spss", label: "SPSS" }, { id: "r", label: "R" }], maxSelect: 2 },
        { id: "pack", type: "image_picker", title: "Pick a pack", options: [img("red"), img("blue")] },
        { id: "budget", type: "slider", title: "Budget range", min: 0, max: 1000, step: 50, range: true },
      ],
    },
    {
      id: "p2",
      questions: [
        {
          id: "items",
          type: "matrix_dynamic",
          title: "What did you buy?",
          maxRows: 3,
          minRows: 1,
          columns: [
            { id: "what", label: "Item", cellType: "text", required: true },
            { id: "qty", label: "Qty", cellType: "number", min: 1 },
            { id: "price", label: "Unit price", cellType: "number" },
          ],
        },
        { id: "total", type: "expression", title: "Total", expression: "sum({q.items.0.price} * {q.items.0.qty}, {q.items.1.price} * {q.items.1.qty})", format: "currency", currency: "LKR" },
        {
          id: "brands",
          type: "matrix_dropdown",
          title: "Brands",
          rows: [{ id: "tea", label: "Tea" }, { id: "milk", label: "Milk" }],
          cellOptions: [{ id: "a", label: "Brand A" }, { id: "b", label: "Brand B" }],
          columns: [
            { id: "brand", label: "Brand", cellType: "dropdown" },
            { id: "also", label: "Also bought", cellType: "multiple_choice" },
            { id: "happy", label: "Satisfied", cellType: "boolean" },
            { id: "stars", label: "Stars", cellType: "rating", max: 5 },
          ],
        },
        { id: "sign", type: "signature", title: "Sign here" },
      ],
      logic: [{ id: "big_spender", if: { question: "total", op: "gte", value: 1000 }, then: [{ type: "end", ending: "vip" }] }],
    },
  ],
  endings: [{ id: "thanks", title: "Thanks" }, { id: "vip", title: "Thanks, VIP" }],
};

const good = {
  contact: { name: "Ann", email: "ann@example.com", age: 41 },
  tools: ["excel", "r"],
  pack: "blue",
  budget: [100, 450],
  items: [
    { what: "Rice", qty: 2, price: 300 },
    { what: "Tea", qty: 1, price: 600 },
  ],
  brands: { tea: { brand: "a", also: ["b"], happy: true, stars: 4 }, milk: { brand: "b" } },
  sign: "data:image/png;base64,iVBORw0KGgo=",
};

test("new question types validate and run", () => {
  assert.deepEqual(validateSurvey(household).errors, []);
  const r = run(household, { answers: { ...good, total: 1 } });
  assert.deepEqual(r.issues, []);
  assert.equal(r.answers.total, 1200, "expression blocks are computed by the engine, not taken from the client");
  assert.equal(r.ending, "vip");
  assert.deepEqual(r.unreachable, ["total"]);
});

test("answer checks for the new types", () => {
  const q = (id: string) => household.pages.flatMap((p) => p.questions).find((x) => x.id === id) as Question;
  const bad: [string, unknown, RegExp][] = [
    ["contact", { email: "x@y.z" }, /Name: required/],
    ["contact", { name: "A", email: "nope" }, /Invalid email/],
    ["contact", { name: "A", phone: "1" }, /Unknown item phone/],
    ["tools", ["excel", "spss", "r"], /at most 2/],
    ["pack", "green", /Unknown option/],
    ["budget", [500, 100], /Low must not be above high/],
    ["budget", [0, 425], /steps of 50/],
    ["budget", 100, /\[low, high\]/],
    ["items", [], /This question is required|at least 1/],
    ["items", [{ qty: 2 }], /Row 1, Item: required/],
    ["items", [{ what: "x", qty: 0 }], /Minimum 1/],
    ["items", [{ what: "a" }, { what: "b" }, { what: "c" }, { what: "d" }], /At most 3 rows/],
    ["brands", { tea: { brand: "z" } }, /Row Tea, Brand: unknown option/],
    ["brands", { soap: {} }, /Unknown row soap/],
    ["brands", { tea: { stars: 6 } }, /expected 1 to 5/],
    ["sign", "data:text/html,hi", /Expected an image/],
    ["logo", "x", /takes no answer/],
  ];
  for (const [id, value, re] of bad) {
    const msg = validateAnswer({ ...q(id), required: true } as Question, value as never);
    assert.match(msg ?? "(accepted)", re, `${id} ${JSON.stringify(value)}`);
  }
});

test("conditions on multiple_text items and validation of the new types", () => {
  let s = ops.setShowIf(household, "items", { question: "contact", row: "age", op: "gte", value: 18 });
  assert.deepEqual(validateSurvey(s).errors, []);
  assert.deepEqual(run(s, { answers: { ...good, contact: { name: "Kid", age: 9 } } }).path, ["p1", "p2"]);
  assert.ok(!("items" in run(s, { answers: { ...good, contact: { name: "Kid", age: 9 } } }).answers));

  s = ops.updateQuestion(s, "brands", { cellOptions: null });
  s = ops.updateQuestion(s, "budget", { min: 10, max: 5 });
  s = ops.updateQuestion(s, "total", { expression: "{q.sign} + 1" });
  s = ops.setShowIf(s, "sign", { question: "logo", op: "answered" });
  const msgs = validateSurvey(s).errors.map((e) => e.message);
  assert.ok(msgs.some((m) => m.includes("Column 'brand' (dropdown) needs options")));
  assert.ok(msgs.some((m) => m.includes("slider min must be below max")));
  assert.ok(msgs.some((m) => m.includes("{q.sign}, which is not answered yet")));
  assert.ok(msgs.some((m) => m.includes("'logo' is a image block")));
});

test("renameId leaves item and cell-option ids alone", () => {
  const s = ops.renameId(household, "contact", "person");
  assert.ok(validateSurvey(s).ok);
  assert.ok(JSON.stringify(s).includes('"id":"name"'));
  assert.ok(JSON.stringify(surveyJsonSchema()).includes("matrix_dynamic"));
});
