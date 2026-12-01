/**
 * UI test for the Dashboard: a chart per question, cross-filtering by
 * clicking a bar, NPS gauge, chart type switch, cross-tab with a chi-square
 * test, NPS by segment, and a saved dashboard that MCP can list.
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

before(async () => {
  if (skip) return;
  ui = await startUi();
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey: example })).status, 200);
  assert.equal((await ui.inPage("POST", "/api/tools/publish_survey", { surveyId: "cx-nps-2027q1" })).status, 200);
  const answers = [
    ...[10, 10, 9, 9, 9, 10, 8, 9, 10, 7].map((nps) => ({ role: "buyer", nps, ...(nps >= 9 ? { promoter_why: "great support and fair price" } : {}) })),
    ...[2, 5, 6, 3, 8, 6, 9, 4, 0, 6].map((nps) => ({ role: "user", nps, ...(nps <= 6 ? { detractor_why: ["price"] } : nps >= 9 ? { promoter_why: "support" } : {}) })),
  ];
  for (const a of answers) {
    const r = await ui.inPage("POST", "/api/public/surveys/cx-nps-2027q1/responses", { answers: a });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
});
after(async () => ui?.stop());

test("charts per question, click to filter, chart type switch", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/cx-nps-2027q1/dashboard`);
  await page.getByText("Base: 20 of 20 responses").waitFor();
  const npsCard = page.getByRole("region", { name: /^Chart How likely/ });
  await npsCard.getByRole("img", { name: /^NPS: 5,/ }).waitFor();
  const role = page.getByRole("region", { name: "Chart Which best describes you?" });
  await role.getByRole("listitem", { name: /^I chose or pay for the product: 50% \(10\)/ }).click();
  await page.getByText("Base: 10 of 20 responses").waitFor();
  await npsCard.getByRole("img", { name: /^NPS: 80,/ }).waitFor();
  await page.getByRole("button", { name: /Remove filter role = "buyer"/ }).click();
  await page.getByText("Base: 20 of 20 responses").waitFor();
  await role.getByLabel("Chart type for role").selectOption("pie");
  await role.locator(".pie-wrap").waitFor();
  const words = page.getByRole("region", { name: /^Chart What do you like most/ });
  await words.getByRole("listitem", { name: "support" }).waitFor();
  await ui.shot("dashboard");
});

test("cross-tab, NPS by segment and a saved dashboard", { skip }, async () => {
  const { page } = ui;
  await page.getByLabel("Cross-tab rows").selectOption("nps");
  await page.getByLabel("Cross-tab columns").selectOption("role");
  const table = page.getByRole("table", { name: /by Which best describes you/ });
  await table.waitFor();
  assert.match(await page.getByRole("region", { name: "Cross-tab" }).textContent(), /Chi-square [\d.]+, df 2, p = [\d.<\s]+\(significant\)/);
  assert.match(await table.locator("sup.sig").first().textContent(), /^[A-C]+$/);
  await page.getByLabel("NPS segment").selectOption("role");
  await page.getByRole("img", { name: /^NPS -70, 95% interval/ }).waitFor();

  await page.evaluate(() => {
    window.prompt = () => "Exec view"; // the harness answers real dialogs with an empty string
  });
  await page.getByRole("button", { name: "Save as dashboard" }).click();
  for (let i = 0; i < 100; i++) {
    const list = (await ui.inPage("POST", "/api/tools/list_dashboards", { surveyId: "cx-nps-2027q1" })).body;
    if (list.length) break;
    await page.waitForTimeout(100);
  }
  const list = (await ui.inPage("POST", "/api/tools/list_dashboards", { surveyId: "cx-nps-2027q1" })).body;
  assert.equal(list[0].name, "Exec view");
  assert.deepEqual(list[0].crosstabs, [{ row: "nps", column: "role" }]);
  assert.equal(list[0].charts.role, "pie");
  await page.getByLabel("Saved dashboard").selectOption("exec_view");
});
