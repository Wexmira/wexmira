/**
 * UI test for the Creator's other tabs: undo/redo, the JSON editor, the theme
 * editor (preset, colour, live preview) and translations (add Sinhala, edit a
 * text, CSV import), then the respondent page in Sinhala with localized
 * buttons and messages.
 *
 * Run: npm run test:ui (builds first).
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { root, skip, startUi } from "./harness.mjs";

const example = JSON.parse(readFileSync(join(root, "packages/schema/examples/cx-nps.json"), "utf8"));
let ui;
const get = async () => (await ui.inPage("POST", "/api/tools/get_survey", { surveyId: "cx-nps-2027q1" })).body;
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

test("undo and redo step through this session's edits", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/cx-nps-2027q1/design`);
  const title0 = (await get()).survey.pages.find((p) => p.id === "drivers").title;
  await page.getByRole("button", { name: "Edit Page drivers title" }).click();
  await page.getByLabel("Page drivers title", { exact: true }).fill("What matters most");
  await page.getByLabel("Page drivers title", { exact: true }).press("Enter");
  assert.ok(await until(async () => (await get()).survey.pages.find((p) => p.id === "drivers").title === "What matters most"));
  await page.getByRole("button", { name: "Undo" }).click();
  assert.ok(await until(async () => JSON.stringify((await get()).survey.pages.find((p) => p.id === "drivers").title) === JSON.stringify(title0)));
  assert.ok(await until(async () => !(await page.getByRole("button", { name: "Redo" }).isDisabled())));
  await page.keyboard.press("Control+Shift+Z");
  assert.ok(await until(async () => (await get()).survey.pages.find((p) => p.id === "drivers").title === "What matters most"));
  assert.ok(await until(() => page.getByRole("button", { name: "Redo" }).isDisabled()), "nothing left to redo");
});

test("JSON editor: a parse error is shown, Check lists problems, Save replaces the draft", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/cx-nps-2027q1/json`);
  const box = page.getByLabel("Survey JSON editor");
  const text = await box.inputValue();
  await box.fill(text.slice(0, -3));
  await page.getByText(/JSON error/).waitFor();
  const doc = JSON.parse(text);
  doc.pages[0].logic[0].then[0].ending = "nowhere";
  await box.fill(JSON.stringify(doc, null, 2));
  await page.getByRole("button", { name: "Check" }).click();
  await page.locator(".problems li.error", { hasText: "nowhere" }).first().waitFor();
  doc.pages[0].logic[0].then[0].ending = "screenout";
  doc.title = "Edited as JSON";
  await box.fill(JSON.stringify(doc, null, 2));
  await page.getByRole("button", { name: "Save JSON" }).click();
  assert.ok(await until(async () => (await get()).survey.title === "Edited as JSON"));
});

test("theme editor: preset swatch, colour field and the live preview follow", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/cx-nps-2027q1/theme`);
  await page.getByRole("group", { name: "Theme presets" }).getByRole("button", { name: "Night" }).click();
  assert.ok(await until(async () => (await get()).survey.theme?.preset === "dark"));
  // The field shows the swatch's colour once the page has reloaded the draft; type after that.
  assert.ok(await until(async () => (await page.getByLabel("Primary Color", { exact: true }).inputValue()) === "#74c0fc"));
  await page.getByLabel("Primary Color", { exact: true }).fill("#e8590c");
  await page.getByLabel("Primary Color", { exact: true }).press("Enter");
  assert.ok(await until(async () => (await get()).survey.theme?.primaryColor === "#e8590c"));
  const preview = page.getByLabel("Theme preview");
  assert.match(await preview.getAttribute("class"), /theme-dark/);
  const brand = await preview.evaluate((el) => getComputedStyle(el).getPropertyValue("--brand").trim());
  assert.equal(brand, "#e8590c");
  await page.getByLabel("Show Question Numbers").click();
  assert.ok(await until(async () => (await get()).survey.settings?.showQuestionNumbers === true));
  await ui.shot("theme-editor");
});

test("translations: add Sinhala, translate a text, import a CSV; the respondent page speaks Sinhala", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/cx-nps-2027q1/translations`);
  for (const l of ["ta", "si"]) {
    await page.getByLabel("Add language").fill(l);
    await page.getByRole("button", { name: "Add language" }).click();
    assert.ok(await until(async () => (await get()).survey.languages?.includes(l)));
    assert.ok(await until(async () => (await page.getByRole("button", { name: `Translate to ${l}` }).count()) === 1));
  }
  assert.deepEqual((await get()).survey.languages, ["en", "ta", "si"]);
  await page.getByRole("button", { name: "Translate to si" }).click();
  const box = page.getByLabel("si for nps.title", { exact: true });
  await box.fill("ඔබ අපව නිර්දේශ කිරීමට කෙතරම් ඉඩ තිබේද?");
  await box.press("Enter");
  assert.ok(await until(async () => (await get()).survey.pages.find((p) => p.id === "loyalty").questions[0].title.si === "ඔබ අපව නිර්දේශ කිරීමට කෙතරම් ඉඩ තිබේද?"));

  const dir = mkdtempSync(join(tmpdir(), "wx-tr-"));
  const csv = join(dir, "si.csv");
  writeFileSync(csv, '﻿key,source,translation\r\nrole.title,x,"ඔබ කවුද, කෙටියෙන්?"\r\nnope.title,x,ignored\r\n');
  await page.getByLabel("Import translations CSV").setInputFiles(csv);
  await page.getByText(/Imported 1 translations \(1 unknown keys skipped\)/).waitFor();
  assert.equal((await get()).survey.pages[0].questions[0].title.si, "ඔබ කවුද, කෙටියෙන්?");
  await ui.shot("translations");

  // Publish and answer in Sinhala: question text, buttons and the required message.
  assert.equal((await ui.inPage("POST", "/api/tools/publish_survey", { surveyId: "cx-nps-2027q1" })).status, 200);
  const p = await ui.browser.newPage();
  await p.goto(`${base}/s/cx-nps-2027q1?lang=si`);
  await p.getByRole("button", { name: /Start|අරඹන්න/ }).click();
  await p.getByText("ඔබ කවුද, කෙටියෙන්?").waitFor();
  await p.getByRole("button", { name: "ඊළඟ" }).click();
  await p.getByText("මෙම ප්‍රශ්නයට පිළිතුරු දීම අනිවාර්යයි").waitFor();
  await p.close();
});
