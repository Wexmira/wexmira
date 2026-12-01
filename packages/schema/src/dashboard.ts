/**
 * Saved dashboards: a named view of a survey's results (filters, which
 * questions in which order, chart type per question, cross-tabs). They live in
 * the survey's metadata.dashboards, so they travel with the survey JSON and
 * the web Dashboard and MCP tools read the same list.
 */
import { z } from "zod";
import { Condition, Id, type Survey } from "./survey.js";
import { OpError } from "./ops.js";
import { allQuestions, isAnswerable } from "./engine.js";
import { DashboardLayout, layoutProblems, normalizeLayout, type LayoutItem } from "./layout.js";

export const CHART_TYPES = ["bar", "column", "pie", "doughnut", "histogram", "gauge", "stacked", "wordcloud", "table"] as const;

export const Dashboard = z
  .object({
    id: Id,
    name: z.string().min(1).max(200),
    filters: z.array(Condition).optional().describe("Every filter must hold (and). Same conditions as display logic."),
    status: z.array(z.enum(["partial", "complete", "screenout", "quota_full"])).optional().describe("Default: complete only."),
    questions: z.array(Id).optional().describe("Questions to show, in order. Default: all answerable questions."),
    charts: z.record(z.string(), z.enum(CHART_TYPES)).optional().describe("Chart type per question id. Default: picked by question type."),
    crosstabs: z.array(z.object({ row: Id, column: Id }).strict()).optional(),
    npsSegments: z.array(z.object({ nps: Id, segment: Id }).strict()).optional(),
    layout: DashboardLayout.optional().describe("Where every widget and container sits (grid columns, rows, nesting, tablet/phone places). Without it the dashboard shows the questions, cross-tabs and NPS segments above in a default grid."),
  })
  .strict();
export type Dashboard = z.infer<typeof Dashboard>;

export function listDashboards(s: Survey): Dashboard[] {
  const list = (s.metadata as { dashboards?: unknown } | undefined)?.dashboards;
  return Array.isArray(list) ? list.filter((d): d is Dashboard => Dashboard.safeParse(d).success) : [];
}

/** Question ids used in the `question` leaves of conditions. */
export function conditionQuestionIds(conds: readonly Condition[]): string[] {
  const out: string[] = [];
  const walk = (c: Condition) => {
    if ("all" in c) c.all.forEach(walk);
    else if ("any" in c) c.any.forEach(walk);
    else if ("not" in c) walk(c.not);
    else if ("question" in c) out.push(c.question);
  };
  conds.forEach(walk);
  return out;
}

/** References to questions that don't exist (or can't be charted), one message each. Empty when the dashboard is fine. */
export function dashboardProblems(s: Survey, d: Dashboard): string[] {
  const byId = new Map(allQuestions(s).map((q) => [q.id, q]));
  const problems: string[] = [];
  const need = (id: string, where: string) => {
    const q = byId.get(id);
    if (!q || !isAnswerable(q)) problems.push(`${where}: no answerable question '${id}'.`);
  };
  for (const id of d.questions ?? []) need(id, "questions");
  for (const id of Object.keys(d.charts ?? {})) need(id, "charts");
  for (const [i, c] of (d.crosstabs ?? []).entries()) { need(c.row, `crosstabs.${i}.row`); need(c.column, `crosstabs.${i}.column`); }
  for (const [i, n] of (d.npsSegments ?? []).entries()) {
    if (byId.get(n.nps)?.type !== "nps") problems.push(`npsSegments.${i}.nps: '${n.nps}' is not an NPS question.`);
    need(n.segment, `npsSegments.${i}.segment`);
  }
  for (const id of conditionQuestionIds(d.filters ?? [])) if (!byId.has(id)) problems.push(`filters: no question '${id}'.`);
  if (d.layout) problems.push(...layoutProblems(d.layout, (id) => (byId.get(id) && isAnswerable(byId.get(id)!) ? byId.get(id)!.type : null)));
  return problems;
}

/** Add or replace a dashboard by id. Refuses references to questions that don't exist. */
export function setDashboard(s: Survey, d: Dashboard): Survey {
  const problems = dashboardProblems(s, d);
  if (problems.length) throw new OpError(`Dashboard '${d.id}': ${problems.join(" ")}`);
  const list = listDashboards(s);
  const i = list.findIndex((x) => x.id === d.id);
  const saved = d.layout ? { ...d, layout: normalizeLayout(d.layout) } : d;
  const next = i >= 0 ? list.map((x, j) => (j === i ? saved : x)) : [...list, saved];
  return { ...s, metadata: { ...(s.metadata ?? {}), dashboards: next } };
}

export function removeDashboard(s: Survey, id: string): Survey {
  const list = listDashboards(s);
  if (!list.some((d) => d.id === id)) throw new OpError(`No dashboard '${id}'. Dashboards: ${list.map((d) => d.id).join(", ") || "none"}.`);
  const next = list.filter((d) => d.id !== id);
  const meta = { ...(s.metadata ?? {}) } as Record<string, unknown>;
  if (next.length) meta.dashboards = next;
  else delete meta.dashboards;
  const out = { ...s, metadata: meta };
  if (!Object.keys(meta).length) delete (out as { metadata?: unknown }).metadata;
  return out;
}

export function getDashboard(s: Survey, id: string): Dashboard {
  const list = listDashboards(s);
  const d = list.find((x) => x.id === id);
  if (!d) throw new OpError(`No dashboard '${id}'. Dashboards: ${list.map((x) => x.id).join(", ") || "none"} (save_dashboard makes one).`);
  return d;
}

const MATRIX = new Set(["matrix", "matrix_dropdown", "matrix_dynamic"]);

/**
 * The layout a dashboard shows: its own, or one made from its questions,
 * cross-tabs and NPS segments (key numbers on top, two charts a row, wide
 * tables full width), so every saved dashboard can be opened in the editor.
 */
export function dashboardLayout(s: Survey, d: Dashboard): DashboardLayout {
  if (d.layout) return normalizeLayout(d.layout);
  const qs = allQuestions(s).filter(isAnswerable);
  const shown = d.questions ? d.questions.map((id) => qs.find((q) => q.id === id)).filter((q): q is (typeof qs)[number] => !!q) : qs;
  const items: LayoutItem[] = [{ id: "kpi_responses", kind: "widget", type: "kpi", metric: "responses", title: "Responses" }];
  items.push({ id: "kpi_completion", kind: "widget", type: "kpi", metric: "completion_rate", title: "Completion rate" });
  const nps = qs.find((q) => q.type === "nps");
  if (nps) items.push({ id: "kpi_nps", kind: "widget", type: "kpi", metric: "nps", question: nps.id, title: "NPS" });
  const csat = qs.find((q) => q.type === "csat");
  if (csat) items.push({ id: "kpi_csat", kind: "widget", type: "kpi", metric: "csat", question: csat.id, title: "CSAT" });
  for (const q of shown.slice(0, 80)) {
    const chart = d.charts?.[q.id];
    const wide = MATRIX.has(q.type);
    items.push({ id: `q_${q.id}`.slice(0, 64), kind: "widget", type: "chart", question: q.id, ...(chart ? { chart } : {}), ...(wide ? { w: 12 } : {}) });
  }
  for (const [i, c] of (d.crosstabs ?? []).entries()) items.push({ id: `crosstab${i + 1}`, kind: "widget", type: "crosstab", row: c.row, column: c.column, title: "Cross-tab" });
  for (const [i, n] of (d.npsSegments ?? []).entries()) items.push({ id: `nps_segment${i + 1}`, kind: "widget", type: "nps_segment", question: n.nps, segment: n.segment, title: "NPS by segment", w: 12 });
  return normalizeLayout({ items });
}

/** Change a dashboard's layout (made from its questions first when it has none yet). */
export function editDashboardLayout(s: Survey, id: string, fn: (l: DashboardLayout) => DashboardLayout): Survey {
  const d = getDashboard(s, id);
  const next = DashboardLayout.safeParse(fn(dashboardLayout(s, d)));
  if (!next.success) throw new OpError(`That layout change doesn't fit the layout format: ${next.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return setDashboard(s, { ...d, layout: next.data });
}
