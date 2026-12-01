/**
 * Lays out a demo dashboard the way an agent would (the MCP layout tools'
 * functions) and renders it with the same renderer as
 * preview_dashboard_screenshot / export_dashboard_pdf: desktop, tablet and
 * phone PNGs and a PDF.
 *   node --experimental-sqlite scripts/dashboard-demo.mjs [outDir]   (default docs/screenshots)
 * Needs Chrome/Edge and the built web app (npm run build:web).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Store } from "@wexmira/db";
import { allTools } from "@wexmira/mcp";

const out = process.argv[2] ?? fileURLToPath(new URL("../docs/screenshots", import.meta.url));
const webDir = fileURLToPath(new URL("../apps/web/dist", import.meta.url));
mkdirSync(out, { recursive: true });
const store = await Store.open(":memory:");
const ctx = { store, baseUrl: "https://surveys.example", exportDir: out, webDir };
const tools = new Map(allTools(ctx).map((t) => [t.name, t]));
const call = async (name, args) => {
  const t = tools.get(name);
  return t.handler(t.input.parse(args));
};

const survey = JSON.parse(readFileSync(fileURLToPath(new URL("../packages/schema/examples/cx-nps.json", import.meta.url)), "utf8"));
await call("create_survey", { survey });
await call("publish_survey", { surveyId: survey.id });
// 60 answers: buyers happier than users; a few comments.
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const words = ["fast support and fair price", "great support", "easy to set up", "reports are clear", "support team is kind"];
for (let i = 0; i < 60; i++) {
  const role = i % 3 === 0 ? "user" : "buyer";
  const nps = Math.max(0, Math.min(10, Math.round((role === "buyer" ? 8.4 : 5.8) + (rnd() - 0.5) * 6)));
  const answers = { role, nps, ...(nps >= 9 ? { promoter_why: words[i % words.length] } : nps <= 6 ? { detractor_why: [["price"], ["support"], ["price", "quality"]][i % 3] } : {}) };
  const r = await store.submitResponse(survey.id, { answers });
  if (r.issues.length) throw new Error(JSON.stringify(r.issues));
}
for (let i = 0; i < 8; i++) await store.submitResponse(survey.id, { answers: { role: "user" }, finished: false });

const S = survey.id;
const D = "loyalty";
await call("save_dashboard", { surveyId: S, dashboard: { id: D, name: "Loyalty overview" } });
await call("set_dashboard_layout", { surveyId: S, dashboardId: D, layout: { width: "fixed", maxWidth: 1240, items: [] } });
const add = (widget, more = {}) => call("add_widget", { surveyId: S, dashboardId: D, widget, ...more });
await add({ id: "intro", type: "text", text: "# Customer loyalty, Q1 2027\nBuyers recommend us far more than day-to-day users. **Price** is the main reason users hold back." , background: { color: "#eef0ff" } }, { w: 12, h: 3 });
await add({ id: "k_resp", type: "kpi", metric: "responses", title: "Responses" });
await add({ id: "k_rate", type: "kpi", metric: "completion_rate", title: "Completion rate" });
await add({ id: "k_nps", type: "kpi", metric: "nps", question: "nps", title: "NPS" });
await add({ id: "k_top", type: "kpi", metric: "top_option", question: "role", title: "Largest group" });
await call("add_container", { surveyId: S, dashboardId: D, container: { id: "drivers", type: "section", title: "What drives the score", collapsible: true } });
await add({ id: "gauge", type: "nps", question: "nps", title: "Net Promoter Score" }, { parent: "drivers", w: 4, h: 7 });
await add({ id: "by_role", type: "nps_segment", question: "nps", segment: "role", title: "NPS by role" }, { parent: "drivers", w: 8, h: 7 });
await add({ id: "why_not", type: "chart", question: "detractor_why", chart: "bar", title: "Why detractors hold back" }, { parent: "drivers", w: 6, h: 7 });
await add({ id: "praise", type: "chart", question: "promoter_why", chart: "wordcloud", title: "What promoters praise" }, { parent: "drivers", w: 6, h: 7 });
await call("add_container", { surveyId: S, dashboardId: D, container: { id: "detail", type: "tabs", title: "Detail" } });
await add({ id: "xt", type: "crosstab", row: "nps", column: "role", title: "NPS groups by role" }, { parent: "detail", h: 8 });
await add({ id: "roles", type: "chart", question: "role", chart: "doughnut", title: "Roles" }, { parent: "detail", h: 8 });
await add({ id: "comments", type: "table", question: "promoter_why", title: "Comments", limit: 10 }, { parent: "detail", h: 8 });
await call("set_widget_size", { surveyId: S, dashboardId: D, itemId: "intro", h: 4, breakpoint: "phone" });

const layout = await call("get_dashboard_layout", { surveyId: S, dashboardId: D });
writeFileSync(join(out, "dashboard-layout-grid.txt"), `${layout.grid}\n\n${(await call("get_dashboard_layout", { surveyId: S, dashboardId: D, breakpoint: "phone" })).grid}\n`);
for (const bp of ["desktop", "tablet", "phone"]) {
  const r = await call("preview_dashboard_screenshot", { surveyId: S, dashboardId: D, breakpoint: bp });
  writeFileSync(join(out, `dashboard-layout-${bp}.png`), Buffer.from(r.image.data, "base64"));
  console.log(`dashboard-layout-${bp}.png ${r.width}x${r.height}`, Object.keys(r.widgetErrors).length ? r.widgetErrors : "");
}
const pdf = await call("export_dashboard_pdf", { surveyId: S, dashboardId: D, path: join(out, "dashboard-layout.pdf") });
console.log(pdf.path, pdf.bytes, "bytes");
await store.close();
