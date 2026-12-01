/**
 * UI test for the Creator: toolbox (click and drag), every question type,
 * the property panel (texts, options, numbers, nested settings, conditions
 * built with the visual builder), the type converter, renaming, panels and
 * drag-and-drop moves. Every change must be a valid survey the MCP tools read.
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
const survey = async () => (await ui.inPage("POST", "/api/tools/get_survey", { surveyId: "cx-nps-2027q1" })).body;
const find = (s, id) => {
  for (const p of s.survey.pages)
    for (const q of p.questions) {
      if (q.id === id) return q;
      for (const c of q.questions ?? q.template ?? []) if (c.id === id) return c;
    }
};

before(async () => {
  if (skip) return;
  ui = await startUi();
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey: example })).status, 200);
});
after(async () => ui?.stop());

test("toolbox: every question type can be added and the survey stays valid", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/cx-nps-2027q1/design`);
  await page.getByRole("button", { name: "Properties of page promoter" }).click();
  const box = page.getByRole("complementary", { name: "Toolbox" });
  const before = (await survey()).survey.pages.find((p) => p.id === "promoter").questions.length;
  const names = await box.getByRole("button").allTextContents();
  assert.equal(names.length, 25, "25 question types");
  for (const n of names) {
    const s0 = (await survey()).revision;
    await page.getByRole("button", { name: "Properties of page promoter" }).click();
    await box.getByRole("button", { name: `Add ${n}`, exact: true }).click();
    await page.waitForFunction(async (r) => (await (await fetch("/api/tools/get_survey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ surveyId: "cx-nps-2027q1" }) })).json()).revision > r, s0);
  }
  const s = await survey();
  assert.equal(s.survey.pages.find((p) => p.id === "promoter").questions.length, before + 25);
  assert.deepEqual(s.errors, []);
  await ui.shot("creator-toolbox");
});

test("property panel edits texts, options, numbers, nested settings and conditions", { skip }, async () => {
  const { page } = ui;
  const q = page.getByRole("listitem", { name: "Question role" });
  await q.getByRole("button", { name: "Properties of role" }).click();
  const props = page.getByRole("complementary", { name: "Properties" });
  await props.getByLabel("Description", { exact: true }).fill("Pick the closest one");
  await props.getByLabel("Description", { exact: true }).press("Enter");
  await page.waitForFunction(() => document.querySelector('[aria-label="Question role"]')?.textContent !== null);
  await assert.doesNotReject(async () => {
    for (let i = 0; i < 40 && find(await survey(), "role").description !== "Pick the closest one"; i++) await page.waitForTimeout(100);
  });
  assert.equal(find(await survey(), "role").description, "Pick the closest one");

  // An option label and a numeric code in the list editor.
  await props.getByLabel("Value of option 1", { exact: true }).fill("11");
  await props.getByLabel("Value of option 1", { exact: true }).press("Enter");
  for (let i = 0; i < 40 && find(await survey(), "role").options[0].value !== 11; i++) await page.waitForTimeout(100);
  assert.equal(find(await survey(), "role").options[0].value, 11);

  // nps: required checkbox and a visual condition (show only when role is buyer).
  await page.getByRole("listitem", { name: "Question detractor_why" }).getByRole("button", { name: "Properties of detractor_why" }).click();
  const showIf = props.locator(".field", { hasText: "Show if" }).first();
  const had = find(await survey(), "detractor_why").showIf;
  if (had) await showIf.getByRole("button", { name: "Remove rule" }).first().click();
  else await showIf.getByRole("button", { name: /Add condition/ }).click();
  if (had) {
    await props.getByRole("button", { name: "Save condition" }).click();
    for (let i = 0; i < 40 && find(await survey(), "detractor_why").showIf; i++) await page.waitForTimeout(100);
    await showIf.getByRole("button", { name: /Add condition/ }).click();
  }
  await showIf.getByLabel("Condition subject").selectOption("q:nps");
  await showIf.getByLabel("Operator").selectOption("lte");
  await showIf.getByLabel("Value").selectOption("6");
  await showIf.getByRole("button", { name: "Combine with and" }).click();
  await showIf.getByLabel("Condition subject").nth(1).selectOption("q:role");
  await showIf.getByLabel("Value").nth(1).selectOption({ index: 1 });
  await props.getByRole("button", { name: "Save condition" }).click();
  for (let i = 0; i < 40 && !find(await survey(), "detractor_why").showIf?.all; i++) await page.waitForTimeout(100);
  const cond = find(await survey(), "detractor_why").showIf;
  assert.equal(cond.all.length, 2);
  assert.deepEqual(cond.all[0], { question: "nps", op: "lte", value: 6 });
  assert.equal(cond.all[1].question, "role");
  await ui.shot("creator-properties");
  assert.deepEqual((await survey()).errors, []);
});

test("type converter, rename and panels", { skip }, async () => {
  const { page } = ui;
  const props = page.getByRole("complementary", { name: "Properties" });
  await page.getByRole("listitem", { name: "Question detractor_why" }).getByRole("button", { name: "Properties of detractor_why" }).click();
  await props.getByLabel("Question type").selectOption("tagbox");
  for (let i = 0; i < 40 && find(await survey(), "detractor_why").type !== "tagbox"; i++) await page.waitForTimeout(100);
  const t = find(await survey(), "detractor_why");
  assert.equal(t.type, "tagbox");
  assert.ok(t.options.length >= 4 && t.showIf, "options and condition kept");

  await props.getByRole("button", { name: "Rename detractor_why" }).click();
  await props.getByLabel("New id for detractor_why").fill("why_low");
  await props.getByLabel("New id for detractor_why").press("Enter");
  await page.getByRole("listitem", { name: "Question why_low" }).waitFor();
  assert.ok(find(await survey(), "why_low"));

  // Numbers inside a nested object (validation of an open text).
  const panelQ = (await survey()).survey.pages.find((p) => p.id === "promoter").questions.find((q) => q.type === "panel");
  assert.ok(panelQ, "a panel from the toolbox");
  await page.getByRole("listitem", { name: `Question ${panelQ.id}` }).getByRole("button", { name: `Properties of ${panelQ.id}` }).first().click();
  await props.getByLabel("Question type").selectOption("dynamic_panel");
  for (let i = 0; i < 40 && find(await survey(), panelQ.id).type !== "dynamic_panel"; i++) await page.waitForTimeout(100);
  assert.equal(find(await survey(), panelQ.id).template.length, 1);
  await props.getByLabel("Max panels").fill("4");
  await props.getByLabel("Max panels").press("Enter");
  for (let i = 0; i < 40 && find(await survey(), panelQ.id).maxPanels !== 4; i++) await page.waitForTimeout(100);
  assert.equal(find(await survey(), panelQ.id).maxPanels, 4);
  assert.deepEqual((await survey()).errors, []);
});

/** HTML5 drag and drop with a real DataTransfer: dragstart on the source, dragover + drop on the target. */
async function dnd(page, source, target) {
  const dt = await page.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent("dragstart", { dataTransfer: dt });
  await target.dispatchEvent("dragover", { dataTransfer: dt });
  await target.dispatchEvent("drop", { dataTransfer: dt });
}

test("drag a question from one page to another, and a toolbox type into a page", { skip }, async () => {
  const { page } = ui;
  const screener = () => survey().then((s) => s.survey.pages.find((p) => p.id === "screener").questions);
  await dnd(page, page.getByRole("listitem", { name: "Question contact_ok" }), page.getByRole("region", { name: "Page screener" }).locator(".drop-slot").last());
  for (let i = 0; i < 40 && !(await screener()).some((q) => q.id === "contact_ok"); i++) await page.waitForTimeout(100);
  assert.equal((await screener()).at(-1).id, "contact_ok");
  // Dropped onto a question: lands before it.
  await dnd(page, page.getByRole("complementary", { name: "Toolbox" }).getByRole("button", { name: "Add NPS (0-10)" }), page.getByRole("listitem", { name: "Question role" }));
  for (let i = 0; i < 40 && (await screener())[0].id === "role"; i++) await page.waitForTimeout(100);
  assert.equal((await screener())[0].type, "nps");
  assert.deepEqual((await survey()).errors, []);
});
