/**
 * UI test for the dashboard layout editor: a saved dashboard drawn with its
 * layout, edit mode (add a KPI card, set its width as a number, resize it by
 * dragging its corner, move it by its grip), a section container with a text
 * widget inside, the phone view, saving into the dashboard definition, the
 * PDF, and a read-only link that works without signing in until revoked.
 *
 * Run: npm run test:ui (builds first).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { root, skip, startUi } from "./harness.mjs";

const example = JSON.parse(readFileSync(join(root, "packages/schema/examples/cx-nps.json"), "utf8"));
const S = "cx-nps-2027q1";
let ui;

before(async () => {
  if (skip) return;
  ui = await startUi();
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey: example })).status, 200);
  assert.equal((await ui.inPage("POST", "/api/tools/publish_survey", { surveyId: S })).status, 200);
  for (const [i, nps] of [10, 10, 9, 9, 8, 2, 5, 6, 9, 4].entries()) {
    const r = await ui.inPage("POST", `/api/public/surveys/${S}/responses`, { answers: { role: i < 5 ? "buyer" : "user", nps } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  assert.equal((await ui.inPage("POST", "/api/tools/save_dashboard", { surveyId: S, dashboard: { id: "exec", name: "Exec view", questions: ["role", "nps"] } })).status, 200);
});
after(async () => ui?.stop());

const item = (id) => ui.page.locator(`.litem[data-li="${id}"]`);
const label = async (id) => (await item(id).getAttribute("aria-label")) ?? "";
/** Wait until an item's label (its place and size) matches; on timeout say what it is instead. */
async function until(id, re) {
  for (let i = 0; i < 100; i++) {
    if (re.test(await label(id))) return;
    await ui.page.waitForTimeout(100);
  }
  const all = await ui.page.locator(".litem").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")).join(" | "));
  assert.fail(`${id}: ${await label(id)} (wanted ${re}); all: ${all}`);
}
const layout = async () => (await ui.inPage("POST", "/api/tools/get_dashboard_layout", { surveyId: S, dashboardId: "exec" })).body;

test("a saved dashboard shows its layout; edit: add, size by number, drag to resize and move", { skip }, async () => {
  const { page, base } = ui;
  await page.goto(`${base}/surveys/${S}/dashboard`);
  await page.getByLabel("Saved dashboard").selectOption("exec");
  await page.getByRole("group", { name: "Responses: 10" }).waitFor();
  await page.getByRole("region", { name: /^Widget How likely/ }).getByRole("img", { name: /^NPS: 10,/ }).waitFor();

  await page.getByRole("button", { name: "Edit layout" }).click();
  await page.getByRole("toolbar", { name: "Layout editor" }).waitFor();
  await page.getByLabel("Add widget").selectOption("kpi");
  await item("kpi").waitFor();
  const props = page.getByRole("complementary", { name: "Layout properties" });
  await props.getByLabel("Title", { exact: true }).fill("Base");
  await props.getByLabel("Width (columns)").fill("4");
  await props.getByLabel("Width (columns)").press("Enter");
  await until("kpi", /4 wide/);

  // Drag the corner of the first KPI card two columns wider and one row taller.
  const before = await label("kpi_responses");
  assert.match(before, /column 1, row 1, 3 wide, 3 high/);
  const grid = await page.locator(".lcanvas > .lgrid").boundingBox();
  const step = (grid.width + 12) / 12;
  const corner = await item("kpi_responses").locator(".lr-se").boundingBox();
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x + step * 2, corner.y + 30, { steps: 8 });
  await page.mouse.move(corner.x + step * 2 + 4, corner.y + 52, { steps: 4 });
  await page.mouse.up();
  await until("kpi_responses", /5 wide, 4 high/);

  // Move the NPS KPI by its grip to the right edge of its row (the wider cards pushed it down a row).
  const grip = await item("kpi_nps").locator(".lw-grip").boundingBox();
  const from = await label("kpi_nps");
  const col = Number(/column (\d+)/.exec(from)[1]);
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + step * (13 - 3 - col) + 6, grip.y + 4, { steps: 10 });
  await page.mouse.up();
  const row = /row (\d+)/.exec(from)[1];
  await until("kpi_nps", new RegExp(`column 10, row ${row}, 3 wide`));
  // Keyboard: Shift+Down makes the selected item one row taller.
  await item("kpi_nps").focus();
  await page.keyboard.press("Shift+ArrowDown");
  await until("kpi_nps", /3 wide, 4 high/);
  await page.getByRole("toolbar", { name: "Layout editor" }).getByRole("button", { name: "Undo" }).click();
  await until("kpi_nps", /3 wide, 3 high/);
});

test("containers: a section holding a text widget, phone view, save into the dashboard", { skip }, async () => {
  const { page } = ui;
  await page.getByLabel("Add container").selectOption("section");
  await item("section").waitFor();
  assert.equal(await page.getByLabel("Add to").inputValue(), "section", "new widgets go into the new section");
  await page.getByLabel("Add widget").selectOption("text");
  await item("text").waitFor();
  const props = page.getByRole("complementary", { name: "Layout properties" });
  await props.getByLabel("Text", { exact: true }).fill("# Notes\n- **Buyers** are happier");
  await item("section").locator(".lw-text b", { hasText: "Buyers" }).waitFor();
  await props.getByLabel("Width (columns)").fill("12");
  await props.getByLabel("Width (columns)").press("Enter");
  await ui.shot("dashboard-layout-editor");

  // Phone: one column, everything stacked; a phone-only height.
  await page.getByRole("button", { name: "Phone" }).click();
  await until("kpi_responses", /1 wide/);
  await item("kpi").click();
  await props.getByLabel("Height (rows)").fill("2");
  await props.getByLabel("Height (rows)").press("Enter");
  await until("kpi", /1 wide, 2 high/);
  await ui.shot("dashboard-layout-phone");
  await page.getByRole("button", { name: "Desktop" }).click();

  await page.getByRole("button", { name: "Save layout" }).click();
  await page.getByRole("button", { name: "Edit layout" }).waitFor();
  const l = await layout();
  assert.equal(l.generated, false);
  const by = (items, id) => items.flatMap((i) => [i, ...(i.items ?? [])]).find((i) => i.id === id);
  assert.deepEqual([by(l.layout.items, "kpi_responses").w, by(l.layout.items, "kpi_responses").h], [5, 4]);
  assert.deepEqual([by(l.layout.items, "kpi").w, by(l.layout.items, "kpi").title, by(l.layout.items, "kpi").at], [4, "Base", { phone: { h: 2 } }]);
  assert.deepEqual(by(l.layout.items, "section").items.map((i) => i.id), ["text"]);
  // The view shows the saved layout; the PDF uses it.
  await page.getByRole("region", { name: "Section New section" }).waitFor();
  const pdf = await page.evaluate(async (s) => {
    const r = await fetch(`/api/surveys/${s}/dashboards/exec/pdf`);
    return { status: r.status, type: r.headers.get("content-type"), head: new TextDecoder().decode((await r.arrayBuffer()).slice(0, 5)) };
  }, S);
  assert.deepEqual(pdf, { status: 200, type: "application/pdf", head: "%PDF-" });
  await ui.shot("dashboard-layout-view");
});

test("read-only link: works without an account, then revoked", { skip }, async () => {
  const { page, base, browser } = ui;
  await page.getByRole("button", { name: "Share" }).click();
  const dialog = page.getByRole("dialog", { name: "Share dashboard" });
  await dialog.getByLabel("Link label").fill("Board");
  await dialog.getByRole("button", { name: "Create link" }).click();
  const url = await dialog.getByLabel("New link").textContent();
  assert.match(url, /\/share\/d\/wxd_/);
  await ui.shot("dashboard-share", dialog);

  const guest = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await guest.goto(url.replace(/^https?:\/\/[^/]+/, base));
  await guest.getByRole("heading", { name: "Exec view" }).waitFor();
  await guest.getByRole("group", { name: "Responses: 10" }).waitFor();
  await guest.getByRole("region", { name: "Section New section" }).waitFor();
  assert.equal(await guest.getByRole("button", { name: "Edit layout" }).count(), 0);
  await ui.shot("dashboard-shared", guest);

  await dialog.getByRole("button", { name: "Revoke Board" }).click();
  await dialog.getByText("No links yet.").waitFor();
  await guest.reload();
  await guest.getByRole("heading", { name: "Dashboard not available" }).waitFor();
  await guest.close();
});
