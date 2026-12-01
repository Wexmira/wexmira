/**
 * UI test for drafts and versions: the "unpublished changes" badge, compare
 * live vs draft, publish with a note, the Versions tab (make an older
 * version live, preview a version, restore into the draft, history), Save
 * draft, responses filtered by version, unpublish.
 *
 * Run: npm run test:ui (builds first). Screenshots with npm run screenshots.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { root, skip, startUi } from "./harness.mjs";

const example = JSON.parse(readFileSync(join(root, "packages/schema/examples/cx-nps.json"), "utf8"));
const id = "cx-nps-2027q1";
let ui;

before(async () => {
  if (skip) return;
  ui = await startUi();
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey: example })).status, 200);
  assert.equal((await ui.inPage("POST", "/api/tools/publish_survey", { surveyId: id, note: "Launch" })).status, 200);
  for (const nps of [9, 4]) assert.equal((await ui.inPage("POST", `/api/public/surveys/${id}/responses`, { answers: { role: "buyer", nps, ...(nps >= 9 ? { promoter_why: "fast" } : { detractor_why: ["price"] }) } })).status, 200);
});
after(async () => ui?.stop());

test("draft changes show as unpublished; compare live vs draft; publish with a note", { skip }, async () => {
  const { page, base } = ui;
  const d = (await ui.inPage("POST", "/api/tools/get_survey", { surveyId: id, format: "outline" })).body;
  assert.equal((await ui.inPage("POST", "/api/tools/update_survey_settings", { surveyId: id, title: "How are we doing in 2027?", expectedRevision: d.revision })).status, 200);
  await page.goto(`${base}/surveys/${id}/design`);
  await page.getByText("live v1").waitFor();
  await page.getByRole("link", { name: "unpublished changes" }).click();
  const cmp = page.getByRole("region", { name: "Compare versions" });
  await cmp.getByText("v1 → Draft: 0 added, 0 removed, 1 changed, 0 moved.").waitFor();
  await cmp.getByRole("cell", { name: "How are we doing in 2027?" }).waitFor();
  await ui.shot("versions-compare", cmp);

  await page.getByLabel("Version note").fill("New title for 2027");
  await page.getByRole("button", { name: "Publish new version" }).click();
  await page.getByText("Published. New responses use this version.").waitFor();
  await page.getByText("live v2").waitFor();
  assert.equal(await page.getByRole("link", { name: "unpublished changes" }).count(), 0);
  assert.equal(await page.getByLabel("Version note").inputValue(), "", "the note box is cleared after publishing");
  const versions = page.getByRole("table", { name: "Versions" });
  await versions.getByRole("cell", { name: "New title for 2027" }).waitFor();
  await versions.getByRole("row", { name: /v2 live/ }).waitFor();
});

test("make an older version live, preview it, restore it into the draft, history", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/${id}/versions`);
  const versions = page.getByRole("table", { name: "Versions" });
  await versions.getByRole("button", { name: "Make v1 live" }).click();
  await page.getByText("Version 1 is live.").waitFor();
  await versions.getByRole("row", { name: /v1 live/ }).waitFor();
  const pub = await page.evaluate(async (s) => (await fetch(`/api/public/surveys/${s}`)).json(), id);
  assert.equal(pub.version, 1, "respondents get v1 again");
  await page.getByText("live v1", { exact: true }).waitFor();

  await versions.getByRole("button", { name: "Preview v1" }).click();
  const preview = page.getByRole("region", { name: "Preview of v1" });
  await preview.getByRole("heading", { name: "Tell us about your experience" }).waitFor();
  await preview.getByRole("button", { name: "Start" }).click();
  await preview.getByText("Which best describes you?").waitFor();
  await page.getByRole("region", { name: "Preview of v1" }).scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, 0));
  await ui.shot("versions");
  await preview.getByRole("button", { name: "Close" }).click();

  await versions.getByRole("button", { name: "Compare v1 and v2" }).click();
  await page.getByRole("region", { name: "Compare versions" }).getByText("v1 → v2: 0 added, 0 removed, 1 changed, 0 moved.").waitFor();

  await versions.getByRole("button", { name: "Restore v1 to the draft" }).click();
  await page.getByText("The draft now holds version 1.").waitFor();
  assert.equal((await ui.inPage("POST", "/api/tools/get_survey", { surveyId: id, format: "outline" })).body.title, "How are we doing?");

  const history = page.getByRole("region", { name: "History" });
  await history.getByText(/made live v1/).waitFor();
  await history.getByText(/copied into the draft v1/).waitFor();
  assert.equal(await history.getByText(/published v2/).count(), 1);
});

test("save draft with a note, responses filtered by version, unpublish", { skip }, async () => {
  const { page, base } = ui;
  await ui.inPage("POST", `/api/public/surveys/${id}/responses`, { answers: { role: "user", nps: 10, promoter_why: "great" } });
  await page.goto(`${base}/surveys/${id}/design`);
  await page.getByLabel("Version note").fill("Checked by Ana");
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.getByText("Draft saved. Respondents still get the live version.").waitFor();
  await page.getByText("draft saved", { exact: true }).waitFor();

  await page.goto(`${base}/surveys/${id}/responses`);
  const table = page.getByRole("table", { name: "Responses" });
  await table.locator("tbody tr").nth(2).waitFor();
  await page.getByLabel("Survey version").selectOption("1");
  await page.waitForURL(/version=1/);
  await page.waitForFunction(() => document.querySelectorAll("table[aria-label=Responses] tbody tr").length === 3);
  assert.deepEqual(await page.getByLabel("Survey version").locator("option").allInnerTexts(), ["all versions", "v1 (3)"], "only versions with responses are offered");
  assert.equal(await table.locator("tbody tr td:nth-child(2)").first().innerText(), "v1");
  await page.getByLabel("Survey version").selectOption("");
  await page.waitForURL((u) => !u.search.includes("version="));

  await page.goto(`${base}/surveys/${id}/versions`);
  await page.getByRole("region", { name: "Draft" }).getByText(/Last “Save draft”.*Checked by Ana/).waitFor();
  await page.getByRole("button", { name: "Unpublish this survey" }).click();
  await page.getByText("Unpublished. The respondent link no longer works.").waitFor();
  await page.locator(".pill", { hasText: "unpublished" }).first().waitFor();
  const r = await page.evaluate(async (s) => (await fetch(`/api/public/surveys/${s}`)).status, id);
  assert.equal(r, 410);
  assert.equal(await page.getByRole("table", { name: "Versions" }).getByText("live", { exact: true }).count(), 0);
});

test("viewers see the history but no version actions", { skip }, async () => {
  const { page, base } = ui;
  assert.equal((await ui.inPage("POST", "/api/users", { email: "v@example.com", password: "viewer-pass-1", role: "viewer" })).status, 201);
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email", { exact: true }).fill("v@example.com");
  await page.getByLabel("Password", { exact: true }).fill("viewer-pass-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Surveys" }).or(page.getByRole("heading", { name: "Published versions" })).first().waitFor();
  await page.goto(`${base}/surveys/${id}/versions`);
  await page.getByRole("heading", { name: "Published versions" }).waitFor();
  await page.getByRole("table", { name: "Versions" }).waitFor();
  for (const name of [/^Make v\d live$/, /^Restore v\d to the draft$/, "Save draft", "Unpublish this survey"]) assert.equal(await page.getByRole("button", { name }).count(), 0, String(name));
  assert.equal(await page.getByRole("button", { name: "Preview v2" }).count(), 1);
});
