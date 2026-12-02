/**
 * Respondent page with the bigger question types: matrix with dropdown and
 * number cells, a dynamic matrix (add rows), a dynamic panel (two entries)
 * and a signature drawn with the pointer. The server's engine must accept the
 * answers and store them in the format's shapes.
 *
 * Run: npm run test:ui (builds first).
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { skip, startUi } from "./harness.mjs";

let ui;
const survey = {
  schemaVersion: 1,
  id: "types",
  title: "Household",
  pages: [
    {
      id: "p1",
      questions: [
        {
          id: "usage",
          type: "matrix_dropdown",
          title: "Your devices",
          rows: [{ id: "phone", label: "Phone" }, { id: "laptop", label: "Laptop" }],
          cellOptions: [{ id: "daily", label: "Daily" }, { id: "weekly", label: "Weekly" }],
          columns: [{ id: "often", label: "How often", cellType: "dropdown" }, { id: "hours", label: "Hours", cellType: "number" }],
        },
        { id: "trips", type: "matrix_dynamic", title: "Trips", columns: [{ id: "city", label: "City", cellType: "text" }, { id: "nights", label: "Nights", cellType: "number" }] },
      ],
    },
    {
      id: "p2",
      questions: [
        {
          id: "kids",
          type: "dynamic_panel",
          title: "Children",
          panelTitle: "Child {{panel.index}}",
          template: [
            { id: "kid_name", type: "open_text", title: "Name", required: true },
            { id: "kid_age", type: "open_text", inputType: "number", title: "Age" },
          ],
        },
        { id: "sign", type: "signature", title: "Sign here", required: true },
      ],
    },
  ],
  // A signature is personal data: the survey needs a privacy notice to be published.
  privacy: { notice: { short: "We keep your answers and signature for this test only.", policyVersion: "1" } },
};

before(async () => {
  if (skip) return;
  ui = await startUi();
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey })).status, 200);
  assert.equal((await ui.inPage("POST", "/api/tools/publish_survey", { surveyId: "types" })).status, 200);
});
after(async () => ui?.stop());

test("matrices, a dynamic panel and a signature are answered and stored in the format's shapes", { skip }, async () => {
  const { browser, base } = ui;
  const p = await browser.newPage({ viewport: { width: 420, height: 900 } });
  await p.goto(`${base}/s/types`);
  await p.getByLabel("Phone, How often").selectOption("daily");
  await p.getByLabel("Phone, Hours").fill("3");
  await p.getByLabel("Laptop, How often").selectOption("weekly");
  await p.getByLabel("City 1").fill("Kandy");
  await p.getByLabel("Nights 1").fill("2");
  await p.getByRole("button", { name: "+ Add row" }).click();
  await p.getByLabel("City 2").fill("Galle");
  await p.getByRole("button", { name: "Next" }).click();

  await p.getByText("Child 1").waitFor();
  await p.getByRole("button", { name: "Submit" }).click();
  await p.locator(".error").first().waitFor(); // name and signature are required
  await p.getByRole("group", { name: "Child 1" }).getByLabel("Name").fill("Nimal");
  await p.getByRole("group", { name: "Child 1" }).getByLabel("Age").fill("7");
  await p.getByRole("button", { name: "+ Add entry" }).click();
  await p.getByRole("group", { name: "Child 2" }).getByLabel("Name").fill("Sita");
  const pad = p.locator(".signature canvas");
  const box = await pad.boundingBox();
  await p.mouse.move(box.x + 20, box.y + 40);
  await p.mouse.down();
  for (let i = 1; i <= 10; i++) await p.mouse.move(box.x + 20 + i * 25, box.y + 40 + (i % 2) * 30);
  await p.mouse.up();
  await p.getByRole("button", { name: "Submit" }).click();
  await p.getByRole("heading", { name: "Thank you!" }).waitFor();
  await p.close();

  const list = (await ui.inPage("POST", "/api/tools/list_responses", { surveyId: "types" })).body;
  const r = (list.responses ?? list)[0];
  assert.equal(r.status, "complete");
  assert.deepEqual(r.answers.usage, { phone: { often: "daily", hours: 3 }, laptop: { often: "weekly" } });
  assert.deepEqual(r.answers.trips, [{ city: "Kandy", nights: 2 }, { city: "Galle" }]);
  assert.deepEqual(r.answers.kids, [{ kid_name: "Nimal", kid_age: 7 }, { kid_name: "Sita" }]);
  assert.match(r.answers.sign, /^data:image\/png;base64,/);
});
