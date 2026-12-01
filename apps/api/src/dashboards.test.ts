/**
 * Dashboards over HTTP: layout REST routes with roles, the numbers per
 * widget, read-only links that work without an account (and stop working
 * when revoked), and the dashboard PDF drawn with its layout.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Store } from "@wexmira/db";
import { findBrowser } from "@wexmira/pdf";
import { createApp } from "./app.js";

const dir = mkdtempSync(join(tmpdir(), "wx-dash-api-"));
const store = await Store.open(join(dir, "dash.db"));
store.env = {};
const webDir = fileURLToPath(new URL("../../web/dist", import.meta.url));
const app = createApp({ store, baseUrl: "https://surveys.test", webDir });
let base = "";
const S = "cx-nps-2027q1";

before(async () => {
  await new Promise<void>((r) => app.listen(0, r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
after(async () => {
  app.close();
  await store.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

function browser() {
  let cookie = "";
  return async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, { method, headers: { ...(cookie ? { cookie } : {}), origin: base, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const set = r.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!.endsWith("=") ? "" : set.split(";")[0]!;
    const type = r.headers.get("content-type") ?? "";
    const data: any = type.includes("json") ? await r.json() : type.startsWith("text/") ? await r.text() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, body: data, headers: r.headers };
  };
}
const admin = browser();
const viewer = browser();
const anon = browser();

test("setup: survey with responses and a saved dashboard", async () => {
  assert.equal((await admin("POST", "/api/auth/setup", { email: "admin@example.com", password: "admin-pass-1" })).status, 200);
  assert.equal((await admin("POST", "/api/users", { email: "v@example.com", password: "viewer-pass-1", role: "viewer" })).status, 201);
  assert.equal((await viewer("POST", "/api/auth/login", { email: "v@example.com", password: "viewer-pass-1" })).status, 200);
  const survey = JSON.parse(readFileSync(fileURLToPath(new URL("../../../packages/schema/examples/cx-nps.json", import.meta.url)), "utf8"));
  assert.equal((await admin("POST", "/api/tools/create_survey", { survey })).status, 200);
  assert.equal((await admin("POST", "/api/tools/publish_survey", { surveyId: S })).status, 200);
  for (const [i, nps] of [10, 9, 9, 3, 6, 10].entries()) assert.equal((await anon("POST", `/api/public/surveys/${S}/responses`, { answers: { role: i < 3 ? "buyer" : "user", nps } })).status, 200);
  assert.equal((await admin("POST", "/api/tools/save_dashboard", { surveyId: S, dashboard: { id: "exec", name: "Exec", questions: ["role", "nps"] } })).status, 200);
});

test("layout over REST: read (viewer), replace (editor only), numbers per widget", async () => {
  const got = await viewer("GET", `/api/surveys/${S}/dashboards/exec/layout?breakpoint=phone`);
  assert.equal(got.status, 200);
  assert.equal(got.body.generated, true);
  assert.match(got.body.grid, /^phone: 1 columns/);
  const layout = { width: "fixed", items: [{ id: "k", kind: "widget", type: "kpi", metric: "nps", question: "nps", w: 4, h: 3 }, { id: "sec", kind: "container", type: "section", title: "Detail", items: [{ id: "c", kind: "widget", type: "chart", question: "role", chart: "pie" }] }] };
  assert.equal((await viewer("PUT", `/api/surveys/${S}/dashboards/exec/layout`, { layout })).status, 403);
  const put = await admin("PUT", `/api/surveys/${S}/dashboards/exec/layout`, { layout });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.match(put.body.grid, /- sec \[section container\] x0 y3 w12/);
  assert.equal((await admin("PUT", `/api/surveys/${S}/dashboards/exec/layout`, { layout: { items: [{ id: "x", kind: "widget", type: "nps", question: "role" }] } })).status, 400);
  assert.equal((await admin("PUT", `/api/surveys/${S}/dashboards/exec/layout`, {})).status, 400);
  const data = await viewer("GET", `/api/surveys/${S}/dashboards/exec/data`);
  assert.equal(data.status, 200);
  assert.deepEqual([data.body.data.base, data.body.data.kpis.k.value], [6, 33.3]);
  const buyers = await viewer("GET", `/api/surveys/${S}/dashboards/exec/data?filters=${encodeURIComponent(JSON.stringify([{ question: "role", op: "equals", value: "buyer" }]))}`);
  assert.deepEqual([buyers.body.data.base, buyers.body.data.kpis.k.value], [3, 100]);
  assert.equal((await viewer("GET", `/api/surveys/${S}/dashboards/exec/data?filters=nope`)).status, 400);
  assert.equal((await viewer("GET", `/api/surveys/${S}/dashboards/exec/data?status=done`)).status, 400);
  assert.equal((await viewer("GET", `/api/surveys/${S}/dashboards/ghost/layout`)).status, 400);
  // The web layout editor uses the same tools.
  const add = await admin("POST", "/api/tools/add_widget", { surveyId: S, dashboardId: "exec", widget: { type: "text", text: "Hello" }, parent: "sec" });
  assert.equal(add.status, 200);
  assert.equal((await viewer("POST", "/api/tools/move_widget", { surveyId: S, dashboardId: "exec", itemId: "k", x: 4, y: 0 })).status, 403);
  assert.equal((await viewer("POST", "/api/tools/export_dashboard_pdf", { surveyId: S, dashboardId: "exec" })).status, 404, "file-writing tool is MCP only");
});

let link = "";
test("read-only links: public view with the layout and numbers only, then revoked", async () => {
  assert.equal((await viewer("POST", `/api/surveys/${S}/dashboards/exec/shares`, { label: "Board" })).status, 403);
  const made = await admin("POST", `/api/surveys/${S}/dashboards/exec/shares`, { label: "Board" });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  link = made.body.url;
  const token = link.split("/").pop()!;
  assert.match(link, /^https:\/\/surveys\.test\/share\/d\/wxd_/);
  const pub = await anon("GET", `/api/share/dashboards/${token}`);
  assert.equal(pub.status, 200);
  assert.deepEqual([pub.body.dashboard.name, pub.body.data.base, pub.body.layout.width, pub.body.shared], ["Exec", 6, "fixed", true]);
  assert.equal(pub.body.survey, undefined, "no survey JSON");
  assert.ok(!JSON.stringify(pub.body).includes("responseId"), "no single responses for non-text widgets");
  // The SPA page for the link exists (served by the web app).
  if (existsSync(join(webDir, "index.html"))) assert.equal((await anon("GET", `/share/d/${token}`)).status, 200);
  const list = await admin("GET", `/api/surveys/${S}/dashboards/exec/shares`);
  assert.equal(list.body.length, 1);
  assert.equal(list.body[0].views, 1);
  assert.equal((await admin("DELETE", `/api/surveys/${S}/dashboard-shares/${list.body[0].id}`)).status, 200);
  assert.equal((await anon("GET", `/api/share/dashboards/${token}`)).status, 404);
  assert.equal((await anon("GET", `/api/share/dashboards/wxd_${"a".repeat(32)}`)).status, 404);
  assert.equal((await anon("GET", `/api/surveys/${S}/dashboards/exec/layout`)).status, 401);
});

const hasDashboardPage = existsSync(join(webDir, "assets")) && readdirSync(join(webDir, "assets")).some((f) => f.endsWith(".js") && readFileSync(join(webDir, "assets", f), "utf8").includes("__WX_DASHBOARD__"));
test("dashboard PDF and picture with the layout (signed in and by link)", { skip: findBrowser() && hasDashboardPage ? false : "needs Chrome/Edge and the built web app" }, async () => {
  const pdf = await viewer("GET", `/api/surveys/${S}/dashboards/exec/pdf`);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(pdf.body.subarray(0, 5).toString(), "%PDF-");
  const png = await viewer("GET", `/api/surveys/${S}/dashboards/exec/preview.png?breakpoint=tablet`);
  assert.equal(png.body.subarray(1, 4).toString(), "PNG");
  const made = await admin("POST", `/api/surveys/${S}/dashboards/exec/shares`, {});
  const byLink = await anon("GET", `/api/share/dashboards/${made.body.url.split("/").pop()}/pdf`);
  assert.equal(byLink.status, 200);
  assert.equal(byLink.body.subarray(0, 5).toString(), "%PDF-");
});
