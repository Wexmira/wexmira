/**
 * UI test for the logic builder: add a branching rule with the visual editor,
 * edit and reorder it, add a quota with a condition, variables and hidden
 * fields, and check the result with simulate_response (the engine agrees).
 *
 * Run: npm run test:ui (builds first).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { root, skip, startUi } from "./harness.mjs";

const example = JSON.parse(readFileSync(join(root, "packages/schema/examples/cx-nps.json"), "utf8"));
let ui;
const call = async (name, args) => (await ui.inPage("POST", `/api/tools/${name}`, { surveyId: "cx-nps-2027q1", ...args })).body;
const until = async (fn) => {
  for (let i = 0; i < 150; i++) {
    if (await fn()) return true;
    await ui.page.waitForTimeout(100);
  }
  return false;
};

before(async () => {
  if (skip) return;
  ui = await startUi();
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey: example })).status, 200);
});
after(async () => ui?.stop());

test("add a rule with the visual builder, edit it, move it; the engine follows it", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/cx-nps-2027q1/logic`);
  const card = page.getByRole("region", { name: "Rules on promoter" });
  await card.getByRole("button", { name: "+ Add rule" }).click();
  const form = card.locator(".rule-form");
  await form.getByRole("button", { name: /Add condition/ }).click();
  await form.getByLabel("Condition subject").selectOption("q:promoter_why");
  await form.getByLabel("Operator").selectOption("contains");
  await form.getByLabel("Value", { exact: true }).fill("price");
  await form.getByLabel("Action 1").selectOption("end");
  await form.getByLabel("Ending").selectOption("thanks");
  await form.getByRole("button", { name: "+ Add action" }).click();
  await form.getByLabel("Variable value").fill("5");
  await form.getByRole("button", { name: "Add rule" }).click();
  assert.ok(await until(async () => (await call("get_survey")).survey.pages.find((p) => p.id === "promoter").logic?.length === 1));
  const rule = (await call("get_survey")).survey.pages.find((p) => p.id === "promoter").logic[0];
  assert.deepEqual(rule.if, { question: "promoter_why", op: "contains", value: "price" });
  assert.deepEqual(rule.then, [{ type: "end", ending: "thanks" }, { type: "setVariable", variable: "detractor_score", add: 5 }]);

  // The engine ends after the promoter page when the answer mentions price.
  const sim = await call("simulate_response", { answers: { role: "user", nps: 10, promoter_why: "fair price" } });
  assert.equal(sim.ending, "thanks");
  assert.ok(!sim.path.includes("drivers"));
  await ui.shot("logic-builder");

  // Edit: change the jump of the loyalty page's second rule, then move it first.
  const loyalty = page.getByRole("region", { name: "Rules on loyalty" });
  await loyalty.getByRole("button", { name: "Edit rule to_promoter" }).click();
  await loyalty.locator(".rule-form").getByLabel("Value").selectOption("10");
  await loyalty.locator(".rule-form").getByRole("button", { name: "Save rule" }).click();
  assert.ok(await until(async () => (await call("get_survey")).survey.pages.find((p) => p.id === "loyalty").logic[1].if.value === 10));
  await loyalty.getByRole("button", { name: "Move rule to_promoter up" }).click();
  assert.ok(await until(async () => (await call("get_survey")).survey.pages.find((p) => p.id === "loyalty").logic[0].id === "to_promoter"));
  assert.deepEqual((await call("get_survey")).errors, []);
});

test("quotas, variables and hidden fields from the Logic tab", { skip }, async () => {
  const { page } = ui;
  await page.getByRole("button", { name: "+ Add quota" }).click();
  const form = page.getByRole("region", { name: "New quota" });
  await form.getByLabel("Quota name").fill("Neither");
  await form.getByLabel("Quota limit").fill("25");
  await form.getByLabel("Check after page").selectOption("screener");
  await form.getByRole("button", { name: /Add condition/ }).click();
  await form.getByLabel("Condition subject").selectOption("q:role");
  await form.getByLabel("Value").selectOption({ index: 3 });
  await form.getByRole("button", { name: "Save quota" }).click();
  assert.ok(await until(async () => (await call("get_survey")).survey.quotas.length === 3));
  const q = (await call("get_survey")).survey.quotas[2];
  assert.deepEqual([q.id, q.name, q.limit, q.checkAfterPage, q.when.question], ["quota1", "Neither", 25, "screener", "role"]);
  await page.getByRole("button", { name: "Remove quota q_users" }).click();
  assert.ok(await until(async () => !(await call("get_survey")).survey.quotas.some((x) => x.id === "q_users")));

  await page.getByLabel("New variable id").fill("total");
  await page.getByLabel("New variable expression").fill("{q.nps} * 2");
  await page.getByRole("button", { name: "Add variable" }).click();
  assert.ok(await until(async () => (await call("get_survey")).survey.variables.some((v) => v.id === "total" && v.expression === "{q.nps} * 2")));
  await page.getByLabel("New hidden field id").fill("channel");
  await page.getByRole("button", { name: "Add hidden field" }).click();
  assert.ok(await until(async () => (await call("get_survey")).survey.hiddenFields.some((h) => h.id === "channel")));
  await page.getByRole("button", { name: "Remove hidden field channel" }).click();
  assert.ok(await until(async () => !(await call("get_survey")).survey.hiddenFields.some((h) => h.id === "channel")));
  assert.deepEqual((await call("get_survey")).errors, []);
});
