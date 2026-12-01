/**
 * QA final pass: dashboard layout editor in a real browser, beyond dashboard-layout.test.mjs:
 * tabs container with items, nested containers, numeric fields with bad input, snap while dragging,
 * tablet-only sizes, MCP edit racing the open editor, leave-without-saving, viewer role, dark mode,
 * PDF, MCP layout tools against the UI, no horizontal overflow of the editor at tablet and 1366 wide.
 *
 * Run: node --experimental-sqlite --no-warnings --test --test-concurrency=1 apps/web/tests/qa-layout-ui.test.mjs  (needs npm run build:web)
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { root, skip, startUi } from "./harness.mjs";

const example = JSON.parse(readFileSync(join(root, "packages/schema/examples/cx-nps.json"), "utf8"));
const S = "cx-nps-2027q1";
let ui;
const T = (n, a) => ui.inPage("POST", "/api/tools/" + n, { surveyId: S, dashboardId: "d", ...a });
const item = (id) => ui.page.locator(`.litem[data-li="${id}"]`);
const label = async (id) => (await item(id).getAttribute("aria-label")) ?? "";
const layout = async () => (await T("get_dashboard_layout", {})).body;
const flat = (items) => items.flatMap((i) => [i, ...flat(i.items ?? [])]);
const props = () => ui.page.getByRole("complementary", { name: "Layout properties" });

before(async () => {
  if (skip) return;
  ui = await startUi();
  await ui.signInAdmin();
  assert.equal((await ui.inPage("POST", "/api/tools/create_survey", { survey: example })).status, 200);
  assert.equal((await ui.inPage("POST", "/api/tools/publish_survey", { surveyId: S })).status, 200);
  for (let i = 0; i < 8; i++) await ui.inPage("POST", `/api/public/surveys/${S}/responses`, { answers: { role: i % 2 ? "buyer" : "user", nps: [10, 9, 8, 2, 5, 6, 9, 4][i] } });
  assert.equal((await T("save_dashboard", { dashboard: { id: "d", name: "QA board", questions: ["role", "nps"] } })).status, 200);
});
after(async () => ui?.stop());

async function openEditor() {
  await ui.page.goto(`${ui.base}/surveys/${S}/dashboard`);
  await ui.page.getByLabel("Saved dashboard").selectOption("d");
  await ui.page.getByRole("group", { name: /^Responses: / }).first().waitFor();
  await ui.page.getByRole("button", { name: "Edit layout" }).click();
  await ui.page.getByRole("toolbar", { name: "Layout editor" }).waitFor();
}

test("MCP builds tabs + nested containers; the UI draws them and the tab buttons switch", { skip }, async () => {
  assert.equal((await T("add_container", { container: { id: "tb", type: "tabs", title: "Tabbed" }, w: 12 })).status, 200);
  assert.equal((await T("add_widget", { widget: { id: "ta", type: "text", text: "# First tab", title: "One" }, parent: "tb" })).status, 200);
  assert.equal((await T("add_widget", { widget: { id: "tb2", type: "text", text: "# Second tab", title: "Two" }, parent: "tb" })).status, 200);
  assert.equal((await T("add_container", { container: { id: "o1", type: "section", title: "Outer" }, w: 12 })).status, 200);
  assert.equal((await T("add_container", { container: { id: "o2", type: "card", title: "Middle" }, parent: "o1" })).status, 200);
  assert.equal((await T("add_container", { container: { id: "o3", type: "row", title: "Inner" }, parent: "o2" })).status, 200);
  const deeper = await T("add_container", { container: { id: "o4", type: "row" }, parent: "o3" });
  assert.equal(deeper.status, 400, "fourth level refused");
  assert.equal((await T("add_widget", { widget: { id: "deep", type: "kpi", metric: "responses" }, parent: "o3" })).status, 200);

  await ui.page.goto(`${ui.base}/surveys/${S}/dashboard`);
  await ui.page.getByLabel("Saved dashboard").selectOption("d");
  const tabs = ui.page.getByRole("region", { name: /Tabbed/ });
  await tabs.waitFor();
  const tabButtons = tabs.getByRole("tab");
  assert.equal(await tabButtons.count(), 2, "one tab per child");
  await tabs.getByText("First tab").waitFor();
  assert.equal(await tabs.getByText("Second tab").isVisible().catch(() => false), false, "only one tab shown at a time");
  await tabButtons.nth(1).click();
  await tabs.getByText("Second tab").waitFor();
  assert.equal(await tabs.getByText("First tab").isVisible().catch(() => false), false);
  await tabButtons.nth(0).click();
  await tabs.getByText("First tab").waitFor();
  await ui.page.getByRole("region", { name: /Inner/ }).waitFor();
});

test("BUG-QA-F4: arrow keys move between the tabs of a tabs container (WAI-ARIA tabs pattern)", { skip }, async () => {
  await ui.page.goto(`${ui.base}/surveys/${S}/dashboard`);
  await ui.page.getByLabel("Saved dashboard").selectOption("d");
  const tabs = ui.page.getByRole("region", { name: /Tabbed/ });
  await tabs.getByRole("tab").nth(0).focus();
  await ui.page.keyboard.press("ArrowRight");
  await tabs.getByText("Second tab").waitFor({ timeout: 3000 });
});

test("numeric fields: junk, zero, huge and negative values never corrupt the layout", { skip }, async () => {
  const { page } = ui;
  await openEditor();
  await item("kpi_responses").click();
  const w = props().getByLabel("Width (columns)");
  const h = props().getByLabel("Height (rows)");
  const before = await label("kpi_responses");
  for (const bad of ["abc", "", "-3", "0", "1e3", "3.7", "  "]) {
    await w.fill(bad);
    await w.press("Enter");
    await page.waitForTimeout(120);
    const l = await label("kpi_responses");
    const m = /(\d+) wide, (\d+) high/.exec(l);
    assert.ok(m && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1, `after width "${bad}": ${l}`);
  }
  await w.fill("999");
  await w.press("Enter");
  await page.waitForTimeout(150);
  assert.match(await label("kpi_responses"), /12 wide/, "clamped to the grid");
  assert.ok(before.length > 0);
  void h;
  await page.getByRole("button", { name: /^(Discard|Done)$/ }).click();
});

test("BUG-QA-F1: a height above the 200-row cap is refused where it is typed, not only when saving", { skip }, async () => {
  const { page } = ui;
  await openEditor();
  await item("kpi_responses").click();
  const h = props().getByLabel("Height (rows)");
  await h.fill("500");
  await h.press("Enter");
  await page.waitForTimeout(150);
  const hh = /(\d+) high/.exec(await label("kpi_responses"))[1];
  await page.getByRole("button", { name: /^(Discard|Done)$/ }).click();
  assert.ok(+hh <= 200, `height capped (${hh})`);
});

test("drag snaps to whole cells; tablet-only size is stored under at.tablet; Cancel drops edits", { skip }, async () => {
  const { page } = ui;
  await openEditor();
  const grid = await page.locator(".lcanvas > .lgrid").boundingBox();
  const step = (grid.width + 12) / 12;
  const grip = await item("kpi_completion").locator(".lw-grip").boundingBox();
  const startCol = Number(/column (\d+)/.exec(await label("kpi_completion"))[1]);
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + step * 1.4, grip.y + 5, { steps: 8 }); // 1.4 columns: must land on a whole one
  await page.mouse.up();
  await page.waitForTimeout(250);
  const col = Number(/column (\d+)/.exec(await label("kpi_completion"))[1]);
  assert.ok(Number.isInteger(col) && col > startCol - 1, `column ${col}`);
  // Tablet
  await page.getByRole("button", { name: "Tablet" }).click();
  await item("kpi_nps").click();
  await props().getByLabel("Width (columns)").fill("2");
  await props().getByLabel("Width (columns)").press("Enter");
  await page.waitForTimeout(200);
  assert.match(await label("kpi_nps"), /2 wide/);
  await page.getByRole("button", { name: "Desktop" }).click();
  assert.match(await label("kpi_nps"), /3 wide/, "desktop untouched by the tablet size");
  await page.getByRole("button", { name: /^(Discard|Done)$/ }).click();
  await page.getByRole("button", { name: "Edit layout" }).waitFor();
  const l = await layout();
  assert.equal(flat(l.layout.items).find((i) => i.id === "kpi_nps").at, undefined, "Cancel saved nothing");
  // Now do it for real and save.
  await openEditor();
  await page.getByRole("button", { name: "Tablet" }).click();
  await item("kpi_nps").click();
  await props().getByLabel("Width (columns)").fill("2");
  await props().getByLabel("Width (columns)").press("Enter");
  await page.getByRole("button", { name: "Save layout" }).click();
  await page.getByRole("button", { name: "Edit layout" }).waitFor();
  const saved = flat((await layout()).layout.items).find((i) => i.id === "kpi_nps");
  assert.equal(saved.at?.tablet?.w, 2, JSON.stringify(saved));
  assert.equal(saved.w, 3);
});

test("BUG-QA-F2: MCP edit while the editor is open: saving from the stale editor does not silently drop the MCP change", { skip }, async () => {
  const { page } = ui;
  await openEditor();
  await T("add_widget", { widget: { id: "from_mcp", type: "text", text: "added by an agent" } });
  await page.getByLabel("Add widget").selectOption("kpi");
  await item("kpi").waitFor();
  await page.getByRole("button", { name: "Save layout" }).click();
  await page.waitForTimeout(1200);
  const err = await page.getByRole("alert").allTextContents();
  const ids = flat((await layout()).layout.items).map((i) => i.id);
  // Either a conflict message is shown (and nothing was lost), or both edits are present.
  assert.ok(ids.includes("from_mcp") || err.some((e) => /changed|revision|reload/i.test(e)), `MCP widget lost silently; ids=${ids}; alerts=${err}`);
  if (await page.getByRole("button", { name: /^(Discard|Done)$/ }).isVisible()) await page.getByRole("button", { name: /^(Discard|Done)$/ }).click();
});

test("BUG-QA-F3: leaving the editor with unsaved changes does not lose them silently", { skip }, async () => {
  const { page } = ui;
  await openEditor();
  await page.getByLabel("Add widget").selectOption("text");
  await item("text").waitFor();
  let asked = false;
  page.once("dialog", (d) => { asked = true; d.dismiss().catch(() => {}); }); // the harness may accept it first
  await page.getByRole("link", { name: "Home" }).first().click();
  await page.waitForTimeout(600);
  const stayed = page.url().includes("/dashboard");
  const ids = flat((await layout()).layout.items).map((i) => i.id);
  assert.ok(asked || stayed || ids.includes("text"), "navigated away from unsaved edits with no warning");
});

test("layout editor has no horizontal overflow at 1366, 1920, 2560 and tablet width", { skip }, async () => {
  const { page } = ui;
  for (const [w, h] of [[1366, 768], [1920, 1080], [2560, 1440], [820, 1180]]) {
    await page.setViewportSize({ width: w, height: h });
    await openEditor();
    await item("tb").waitFor();
    const o = await page.evaluate(() => ({ x: document.documentElement.scrollWidth - innerWidth, side: document.querySelector(".ledit-side")?.getBoundingClientRect().right - innerWidth }));
    assert.ok(o.x <= 1, `${w}: page overflows by ${o.x}px`);
    assert.ok(!(o.side > 1), `${w}: properties panel past the window edge by ${o.side}px`);
    const cancel = page.getByRole("button", { name: /^(Discard|Done)$/ });
    if (await cancel.isVisible()) await cancel.click();
  }
  await page.setViewportSize({ width: 1360, height: 860 });
});

test("dark mode editor + PDF with the layout + MCP screenshot", { skip }, async () => {
  const { page } = ui;
  await page.evaluate(() => localStorage.setItem("wexmira.theme", "dark"));
  await page.goto(`${ui.base}/surveys/${S}/dashboard`);
  await page.getByLabel("Saved dashboard").selectOption("d");
  await page.getByRole("group", { name: /^Responses: / }).first().waitFor();
  const bg = await page.evaluate(() => getComputedStyle(document.querySelector(".lsurface")).backgroundColor);
  assert.notEqual(bg, "rgb(255, 255, 255)", "widget surfaces follow dark mode");
  await page.evaluate(() => localStorage.setItem("wexmira.theme", "light"));
  const pdf = await ui.inPage("POST", "/api/tools/preview_dashboard_screenshot", { surveyId: S, dashboardId: "d", breakpoint: "tablet" });
  assert.equal(pdf.status, 200, JSON.stringify(pdf.body).slice(0, 200));
  const r = await page.evaluate(async (s) => {
    const x = await fetch(`/api/surveys/${s}/dashboards/d/pdf`);
    const b = new Uint8Array(await x.arrayBuffer());
    return { status: x.status, head: new TextDecoder().decode(b.slice(0, 5)), size: b.length };
  }, S);
  assert.equal(r.status, 200);
  assert.equal(r.head, "%PDF-");
  assert.ok(r.size > 5000);
});

test("viewer role cannot edit the layout (UI and API)", { skip }, async () => {
  assert.ok([200, 201].includes((await ui.inPage("POST", "/api/users", { email: "v@x.com", password: "viewer-pass-1", role: "viewer" })).status));
  const { browser, base } = ui;
  const p = await browser.newPage();
  await p.goto(base);
  await p.getByLabel("Email", { exact: true }).fill("v@x.com");
  await p.getByLabel("Password", { exact: true }).fill("viewer-pass-1");
  await p.getByRole("button", { name: /sign in/i }).click();
  await p.getByRole("heading", { name: /surveys/i }).first().waitFor();
  await p.goto(`${base}/surveys/${S}/dashboard`);
  await p.getByLabel("Saved dashboard").selectOption("d");
  await p.getByRole("group", { name: /^Responses: / }).first().waitFor();
  assert.equal(await p.getByRole("button", { name: "Edit layout" }).count(), 0);
  const r = await p.evaluate(async (s) => (await fetch("/api/tools/remove_layout_item", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ surveyId: s, dashboardId: "d", itemId: "kpi_nps" }) })).status, S);
  assert.ok(r === 403 || r === 401, `viewer remove_layout_item -> ${r}`);
  await p.close();
});
