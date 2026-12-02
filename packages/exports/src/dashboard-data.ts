/**
 * Everything a dashboard layout shows, computed in one go on the filtered
 * base: the analysis of each question a widget reads, its cross-tabs, NPS by
 * segment and key numbers (KPI cards). The web dashboard, the shared
 * read-only link and the dashboard PDF all draw from this one result, so they
 * always show the same numbers.
 */
import { defaultLanguage, walkLayout, type Condition, type DashboardLayout, type Survey } from "@wexmira/schema";
import type { ExportResponse } from "./columns.js";
import { analyze, crosstab, filterResponses, npsBySegment, type Crosstab, type QuestionAnalysis } from "./analytics.js";

export interface Kpi {
  value: number | null;
  /** "%", "" or "pts". */
  unit: string;
  label: string;
  /** 95% interval when there is one. */
  ci?: [number, number] | null;
  /** How many answers the number rests on. */
  n: number;
  /** top_option: the option's label. */
  detail?: string;
}

export interface DashboardData {
  /** Responses in the base (status and filters applied). */
  base: number;
  /** Responses with the chosen statuses, before filters. */
  total: number;
  /** All responses by status (completion rate). */
  counts: Record<string, number>;
  questions: Record<string, QuestionAnalysis>;
  crosstabs: Record<string, Crosstab>;
  segments: Record<string, ReturnType<typeof npsBySegment>>;
  kpis: Record<string, Kpi>;
  /** Widgets that could not be computed (e.g. a question removed from the live version), with the reason. */
  errors: Record<string, string>;
}

export interface DashboardDataOptions {
  filters?: Condition[];
  language?: string;
  /** All responses by status, for completion_rate. */
  counts?: Record<string, number>;
  /** Text answers per open-text question. Default 30. */
  texts?: number;
}

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

export function dashboardData(survey: Survey, responses: ExportResponse[], layout: DashboardLayout, o: DashboardDataOptions = {}): DashboardData {
  const lang = o.language ?? defaultLanguage(survey);
  const base = filterResponses(survey, responses, o.filters);
  const out: DashboardData = { base: base.length, total: responses.length, counts: o.counts ?? {}, questions: {}, crosstabs: {}, segments: {}, kpis: {}, errors: {} };

  // Analyse every question a widget reads, one at a time so a missing one only breaks its own widgets.
  const wanted = new Set<string>();
  walkLayout(layout.items, (i) => {
    if (i.kind === "widget" && i.question && ["chart", "nps", "table", "kpi"].includes(i.type)) wanted.add(i.question);
  });
  const missing = new Map<string, string>();
  for (const id of wanted) {
    try {
      const a = analyze(survey, base, [id], { language: lang, texts: Math.max(o.texts ?? 30, maxLimit(layout, id)) }).questions[0];
      if (a) out.questions[id] = a;
    } catch (e) {
      missing.set(id, e instanceof Error ? e.message : String(e));
    }
  }

  walkLayout(layout.items, (i) => {
    if (i.kind !== "widget") return;
    try {
      if (i.question && missing.has(i.question) && i.type !== "nps_segment") throw new Error(missing.get(i.question));
      if (i.type === "crosstab" && i.row && i.column) out.crosstabs[i.id] = crosstab(survey, base, i.row, i.column, { language: lang });
      else if (i.type === "nps_segment" && i.question && i.segment) out.segments[i.id] = npsBySegment(survey, base, i.question, i.segment, { language: lang });
      else if (i.type === "kpi") out.kpis[i.id] = kpi(i.metric ?? "responses", i.question ? out.questions[i.question] : undefined, i.option, out, i.title);
    } catch (e) {
      out.errors[i.id] = e instanceof Error ? e.message : String(e);
    }
  });
  return out;
}

/**
 * What a read-only shared link may show: no free text (open-text answers, samples, word lists), and nothing
 * based on fewer than minCell responses (privacy.minCellSize), so no one can be singled out. Below minCell in
 * total every widget is hidden; else cross-tab columns, NPS segments and cards resting on a smaller group are.
 */
export function shareSafeData(data: DashboardData, layout: DashboardLayout, minCell: number): DashboardData {
  const hidden = `Hidden on shared links: based on fewer than ${minCell} responses.`;
  const out: DashboardData = { ...data, questions: {}, crosstabs: {}, segments: {}, kpis: {}, errors: { ...data.errors } };
  const small = (n: number) => n > 0 && n < minCell;
  for (const [id, q] of Object.entries(data.questions)) {
    const { texts: _t, words: _w, samples: _s, ...rest } = q;
    out.questions[id] = rest;
  }
  walkLayout(layout.items, (i) => {
    if (i.kind !== "widget" || i.type === "text" || i.type === "image") return;
    const q = i.question ? data.questions[i.question] : undefined;
    if (data.base < minCell) {
      out.errors[i.id] = hidden;
      return;
    }
    if (q?.kind === "text") {
      out.errors[i.id] = "Open-text answers are not shown on shared links.";
      return;
    }
    if (q && small(q.answered)) out.errors[i.id] = hidden;
    const ct = data.crosstabs[i.id];
    if (ct) {
      if (ct.columns.some((c) => small(c.base))) out.errors[i.id] = hidden;
      else out.crosstabs[i.id] = ct;
    }
    const seg = data.segments[i.id];
    if (seg) out.segments[i.id] = { ...seg, segments: seg.segments.filter((s) => !small(s.n)) };
    const k = data.kpis[i.id];
    if (k) {
      if (small(k.n)) out.errors[i.id] = hidden;
      else out.kpis[i.id] = k;
    }
  });
  // Numbers resting on a small group are dropped with their widgets.
  if (data.base < minCell) out.questions = {};
  for (const [id, q] of Object.entries(out.questions)) if (small(q.answered) || q.kind === "text") delete out.questions[id];
  return out;
}

function maxLimit(layout: DashboardLayout, id: string): number {
  let n = 0;
  walkLayout(layout.items, (i) => {
    if (i.kind === "widget" && i.type === "table" && i.question === id) n = Math.max(n, i.limit ?? 20);
  });
  return n;
}

function kpi(metric: string, q: QuestionAnalysis | undefined, option: string | undefined, d: DashboardData, title?: string): Kpi {
  const need = () => {
    if (!q) throw new Error(`The ${metric} card needs a question.`);
    return q;
  };
  switch (metric) {
    case "responses":
      return { value: d.base, unit: "", label: title ?? "Responses", n: d.base };
    case "completion_rate": {
      const all = Object.values(d.counts).reduce((a, b) => a + b, 0);
      const done = d.counts.complete ?? 0;
      return { value: all ? round((done / all) * 100) : null, unit: "%", label: title ?? "Completion rate", n: all };
    }
    case "nps": {
      const x = need().nps;
      return { value: x?.value ?? null, unit: "", label: title ?? "NPS", ci: x?.ci ?? null, n: x?.n ?? 0 };
    }
    case "csat": {
      const x = need().csat;
      return { value: x?.value ?? null, unit: "%", label: title ?? "CSAT", ci: x?.ci ?? null, n: x?.n ?? 0 };
    }
    case "ces": {
      const x = need().ces ?? need().numeric;
      return { value: x?.mean ?? null, unit: "", label: title ?? "CES", ci: x?.ci ?? null, n: x?.n ?? 0 };
    }
    case "mean": {
      const x = need().numeric;
      if (!x) throw new Error(`'${need().id}' has no numbers to average.`);
      return { value: x.mean, unit: "", label: title ?? `Mean ${need().id}`, ci: x.ci, n: x.n };
    }
    case "answered":
      return { value: need().answered, unit: "", label: title ?? `Answered ${need().id}`, n: need().base };
    case "top_option": {
      const counts = need().counts ?? [];
      if (!counts.length) throw new Error(`'${need().id}' has no answer options.`);
      const c = option ? counts.find((x) => x.id === option) : [...counts].sort((a, b) => b.count - a.count)[0];
      if (!c) throw new Error(`'${need().id}' has no option '${option}'.`);
      return { value: c.percent, unit: "%", label: title ?? (option ? c.label : `Top answer`), ci: c.ci, n: need().answered, detail: c.label };
    }
    default:
      throw new Error(`Unknown metric '${metric}'.`);
  }
}
