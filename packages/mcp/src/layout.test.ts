/**
 * Dashboard layouts over a real stdio MCP session, the way Claude Code,
 * Antigravity or Codex would lay out a dashboard: widgets and nested
 * containers, sizes in columns and rows, moves with push-down, tablet and
 * phone places, the text grid, the numbers per widget, a screenshot and a
 * PDF drawn with the layout, and read-only links.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Store } from "@wexmira/db";
import { findBrowser } from "@wexmira/pdf";

const dir = mkdtempSync(join(tmpdir(), "wx-layout-"));
const db = join(dir, "layout.db");
const S = "cx-nps-2027q1";
let client: Client;
let store: Store;

type R = { isError?: boolean; content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] };
async function raw(name: string, args: Record<string, unknown> = {}): Promise<R> {
  return (await client.callTool({ name, arguments: args })) as R;
}
async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
  const r = await raw(name, args);
  const body = JSON.parse((r.content.find((c) => c.type === "text") as { text: string }).text);
  if (r.isError) throw new Error(`${name}: ${JSON.stringify(body)}`);
  return body;
}
async function fails(name: string, args: Record<string, unknown>, why: RegExp): Promise<void> {
  const r = await raw(name, args);
  assert.equal(r.isError, true, `${name} should fail`);
  assert.match((r.content[0] as { text: string }).text, why);
}
const findItem = (items: any[], id: string): any => {
  for (const i of items) {
    if (i.id === id) return i;
    const inner = i.items ? findItem(i.items, id) : null;
    if (inner) return inner;
  }
  return null;
};

before(async () => {
  client = new Client({ name: "layout", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--experimental-sqlite", "--no-warnings", fileURLToPath(new URL("./index.js", import.meta.url))],
      env: { ...(process.env as Record<string, string>), WEXMIRA_DB_URL: db, WEXMIRA_SECRET: "layout-secret-0123456789", WEXMIRA_EXPORT_DIR: dir, WEXMIRA_BASE_URL: "https://surveys.test" },
      stderr: "ignore",
    }),
  );
  store = await Store.open(db);
  const survey = JSON.parse(readFileSync(new URL("../../schema/examples/cx-nps.json", import.meta.url), "utf8"));
  await call("create_survey", { survey });
  await call("publish_survey", { surveyId: S });
  for (const [i, nps] of [10, 10, 9, 9, 9, 10, 8, 9, 10, 7, 2, 5, 6, 3, 8, 6, 9, 4, 0, 6].entries()) {
    const r = await store.submitResponse(S, { answers: { role: i < 10 ? "buyer" : "user", nps } });
    assert.deepEqual(r.issues, []);
  }
  await call("save_dashboard", { surveyId: S, dashboard: { id: "exec", name: "Exec view", questions: ["role", "nps"] } });
});
after(async () => {
  await client.close();
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

test("layout tools are listed with the right hints", async () => {
  const { tools } = await client.listTools();
  const by = new Map(tools.map((t) => [t.name, t]));
  for (const n of ["get_dashboard_layout", "set_dashboard_layout", "set_layout_options", "add_widget", "add_container", "update_layout_item", "set_widget_size", "move_widget", "duplicate_layout_item", "remove_layout_item", "dashboard_data", "preview_dashboard_screenshot", "export_dashboard_pdf", "share_dashboard", "list_dashboard_shares", "revoke_dashboard_share"])
    assert.ok(by.has(n), `missing ${n}`);
  assert.ok(by.get("get_dashboard_layout")!.annotations?.readOnlyHint);
  assert.ok(by.get("remove_layout_item")!.annotations?.destructiveHint);
  // The widget input is described for agents (types and metrics).
  assert.match(JSON.stringify(by.get("add_widget")!.inputSchema), /nps_segment/);
});

test("an agent lays out a dashboard: widgets, containers, sizes, moves, nesting", async () => {
  const first = await call("get_dashboard_layout", { surveyId: S, dashboardId: "exec" });
  assert.equal(first.generated, true);
  assert.deepEqual(first.layout.items.map((i: any) => i.id), ["kpi_responses", "kpi_completion", "kpi_nps", "q_role", "q_nps"]);
  assert.match(first.grid, /^desktop: 12 columns/);

  // A heading across the top: everything else moves down.
  const head = await call("add_widget", { surveyId: S, dashboardId: "exec", widget: { type: "text", text: "# Customer loyalty\n- Q1 2027" }, x: 0, y: 0, w: 12, h: 2 });
  assert.equal(head.itemId, "text");
  assert.match(head.grid, /- text \[text\] x0 y0 w12 h2/);
  assert.match(head.grid, /- kpi_responses \[kpi metric=responses\] x0 y2 w3 h3/);

  // A section holding a card with two widgets; then a tabs container.
  const sec = await call("add_container", { surveyId: S, dashboardId: "exec", container: { id: "loyalty", type: "section", title: "Loyalty", background: { color: "#f1f3f9" }, collapsible: true } });
  assert.equal(sec.itemId, "loyalty");
  await call("add_widget", { surveyId: S, dashboardId: "exec", widget: { id: "gauge", type: "nps", question: "nps" }, parent: "loyalty", w: 4 });
  await call("add_widget", { surveyId: S, dashboardId: "exec", widget: { id: "by_role", type: "nps_segment", question: "nps", segment: "role" }, parent: "loyalty", w: 8 });
  await call("add_container", { surveyId: S, dashboardId: "exec", container: { id: "more", type: "tabs" }, moveItems: ["q_role", "q_nps"] });
  let l = await call("get_dashboard_layout", { surveyId: S, dashboardId: "exec" });
  assert.equal(l.generated, false);
  assert.deepEqual(findItem(l.layout.items, "loyalty").items.map((i: any) => i.id), ["gauge", "by_role"]);
  assert.deepEqual(findItem(l.layout.items, "more").items.map((i: any) => i.id), ["q_role", "q_nps"]);
  assert.match(l.grid, /\n {4}- by_role \[nps_segment question=nps segment=role\] x4 y0 w8/);

  // Size and place, in grid units.
  let r = await call("set_widget_size", { surveyId: S, dashboardId: "exec", itemId: "gauge", h: 9 });
  assert.match(r.grid, /- gauge \[nps question=nps\] x0 y0 w4 h9/);
  r = await call("move_widget", { surveyId: S, dashboardId: "exec", itemId: "kpi_nps", x: 9, y: 2 });
  assert.match(r.grid, /- kpi_nps \[kpi metric=nps question=nps\] x9 y2 w3 h3/);
  r = await call("set_widget_size", { surveyId: S, dashboardId: "exec", itemId: "by_role", fullWidth: true });
  assert.match(r.grid, /- by_role \[nps_segment question=nps segment=role\] x0 y\d+ w12/);
  // Into and out of containers; reorder tabs.
  await call("move_widget", { surveyId: S, dashboardId: "exec", itemId: "q_nps", index: 0 });
  await call("move_widget", { surveyId: S, dashboardId: "exec", itemId: "kpi_completion", parent: "loyalty" });
  await call("move_widget", { surveyId: S, dashboardId: "exec", itemId: "kpi_completion", parent: "root", x: 3, y: 2 });
  l = await call("get_dashboard_layout", { surveyId: S, dashboardId: "exec" });
  assert.deepEqual(findItem(l.layout.items, "more").items.map((i: any) => i.id), ["q_nps", "q_role"]);
  assert.ok(l.layout.items.some((i: any) => i.id === "kpi_completion"));

  // Update fields; duplicate and remove.
  await call("update_layout_item", { surveyId: S, dashboardId: "exec", itemId: "q_role", set: { chart: "pie", title: "Roles" } });
  const dup = await call("duplicate_layout_item", { surveyId: S, dashboardId: "exec", itemId: "loyalty" });
  assert.equal(dup.itemId, "loyalty_copy");
  assert.match(dup.grid, /gauge_copy/);
  await call("remove_layout_item", { surveyId: S, dashboardId: "exec", itemId: "loyalty_copy" });
  l = await call("get_dashboard_layout", { surveyId: S, dashboardId: "exec" });
  assert.equal(findItem(l.layout.items, "gauge_copy"), null);
  assert.equal(findItem(l.layout.items, "q_role").chart, "pie");

  // Tablet and phone.
  const phone = await call("get_dashboard_layout", { surveyId: S, dashboardId: "exec", breakpoint: "phone" });
  assert.match(phone.grid, /^phone: 1 columns/);
  assert.deepEqual(phone.columns, { desktop: 12, tablet: 6, phone: 1 });
  await call("set_widget_size", { surveyId: S, dashboardId: "exec", itemId: "text", h: 3, breakpoint: "phone" });
  l = await call("get_dashboard_layout", { surveyId: S, dashboardId: "exec" });
  assert.deepEqual(findItem(l.layout.items, "text").at, { phone: { h: 3 } });
  assert.equal(findItem(l.layout.items, "text").h, 2, "desktop unchanged");

  // Grid options; the layout is in the draft, so publishing carries it into a version.
  r = await call("set_layout_options", { surveyId: S, dashboardId: "exec", width: "fixed", maxWidth: 1100, rowHeight: 36, compact: true });
  l = await call("get_dashboard_layout", { surveyId: S, dashboardId: "exec" });
  assert.deepEqual([l.layout.width, l.layout.maxWidth, l.layout.rowHeight], ["fixed", 1100, 36]);
  await call("publish_survey", { surveyId: S });
  const v2 = await call("get_version", { surveyId: S, version: 2 });
  assert.ok(JSON.stringify(v2).includes('"loyalty"'), "the layout is part of the published version");

  // Mistakes are refused with a reason.
  await fails("add_widget", { surveyId: S, dashboardId: "exec", widget: { type: "nps", question: "role" } }, /'role' is a single_choice question/);
  await fails("add_widget", { surveyId: S, dashboardId: "exec", widget: { id: "text", type: "text", text: "x" } }, /id 'text' is taken/);
  await fails("add_widget", { surveyId: S, dashboardId: "exec", widget: { type: "chart", question: "role" }, parent: "gauge" }, /is a widget, not a container/);
  await fails("move_widget", { surveyId: S, dashboardId: "exec", itemId: "loyalty", parent: "loyalty" }, /into itself/);
  await fails("update_layout_item", { surveyId: S, dashboardId: "exec", itemId: "gauge", set: { w: "wide" } }, /layout format/);
  await fails("get_dashboard_layout", { surveyId: S, dashboardId: "ghost" }, /No dashboard 'ghost'/);
  await fails("set_widget_size", { surveyId: S, dashboardId: "exec", itemId: "nope", w: 3 }, /No layout item 'nope'/);

  // Back to the generated layout.
  await call("set_dashboard_layout", { surveyId: S, dashboardId: "exec", layout: null });
  assert.equal((await call("get_dashboard_layout", { surveyId: S, dashboardId: "exec" })).generated, true);
});

test("dashboard_data: numbers per widget, with the dashboard's filters or new ones", async () => {
  await call("set_dashboard_layout", {
    surveyId: S,
    dashboardId: "exec",
    layout: {
      items: [
        { id: "n", kind: "widget", type: "kpi", metric: "nps", question: "nps" },
        { id: "box", kind: "container", type: "card", items: [{ id: "x", kind: "widget", type: "crosstab", row: "nps", column: "role" }] },
      ],
    },
  });
  const all = await call("dashboard_data", { surveyId: S, dashboardId: "exec" });
  assert.deepEqual([all.data.base, all.data.kpis.n.value, all.data.crosstabs.x.total], [20, 5, 20]);
  assert.equal(all.dashboard.name, "Exec view");
  const buyers = await call("dashboard_data", { surveyId: S, dashboardId: "exec", filters: [{ question: "role", op: "equals", value: "buyer" }] });
  assert.deepEqual([buyers.data.base, buyers.data.kpis.n.value], [10, 80]);
  // Unsaved layouts (the web editor's) and "all questions".
  const draft = await call("dashboard_data", { surveyId: S, layout: { items: [{ id: "k", kind: "widget", type: "kpi", metric: "completion_rate" }] } });
  assert.deepEqual([draft.data.kpis.k.value, draft.data.kpis.k.unit], [100, "%"]);
});

test("read-only links: made, listed, revoked", async () => {
  const s = await call("share_dashboard", { surveyId: S, dashboardId: "exec", label: "Board" });
  assert.match(s.url, /^https:\/\/surveys\.test\/share\/d\/wxd_[A-Za-z0-9_-]{32}$/);
  assert.equal(s.share.label, "Board");
  const list = await call("list_dashboard_shares", { surveyId: S });
  assert.equal(list.length, 1);
  assert.ok(!JSON.stringify(list).includes(s.url.split("/").pop()), "the token is not listed");
  assert.ok(await store.dashboardShare(s.url.split("/").pop()));
  await call("revoke_dashboard_share", { surveyId: S, shareId: s.share.id });
  assert.equal(await store.dashboardShare(s.url.split("/").pop()), null);
  await fails("share_dashboard", { surveyId: S, dashboardId: "ghost" }, /No dashboard 'ghost'/);
});

const webDist = fileURLToPath(new URL("../../../apps/web/dist", import.meta.url));
const hasDashboardPage = existsSync(join(webDist, "assets")) && readdirSync(join(webDist, "assets")).some((f) => f.endsWith(".js") && readFileSync(join(webDist, "assets", f), "utf8").includes("__WX_DASHBOARD__"));
const canShoot = !!findBrowser() && hasDashboardPage;

test("screenshot and PDF drawn with the layout", { skip: canShoot ? false : "needs Chrome/Edge and the built web app (npm run build:web)" }, async () => {
  const r = await raw("preview_dashboard_screenshot", { surveyId: S, dashboardId: "exec" });
  assert.ok(!r.isError, JSON.stringify(r.content));
  const img = r.content.find((c) => c.type === "image") as { data: string; mimeType: string };
  assert.equal(Buffer.from(img.data, "base64").subarray(1, 4).toString(), "PNG");
  const info = JSON.parse((r.content.find((c) => c.type === "text") as { text: string }).text);
  assert.deepEqual([info.breakpoint, info.width, info.base], ["desktop", 1280, 20]);
  const phone = JSON.parse(((await raw("preview_dashboard_screenshot", { surveyId: S, dashboardId: "exec", breakpoint: "phone" })).content.find((c) => c.type === "text") as { text: string }).text);
  assert.equal(phone.width, 390);
  const pdf = await call("export_dashboard_pdf", { surveyId: S, dashboardId: "exec" });
  assert.equal(readFileSync(pdf.path).subarray(0, 5).toString(), "%PDF-");
});
