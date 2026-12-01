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
  return problems;
}

/** Add or replace a dashboard by id. Refuses references to questions that don't exist. */
export function setDashboard(s: Survey, d: Dashboard): Survey {
  const problems = dashboardProblems(s, d);
  if (problems.length) throw new OpError(`Dashboard '${d.id}': ${problems.join(" ")}`);
  const list = listDashboards(s);
  const i = list.findIndex((x) => x.id === d.id);
  const next = i >= 0 ? list.map((x, j) => (j === i ? d : x)) : [...list, d];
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
