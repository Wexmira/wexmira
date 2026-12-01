/**
 * Dashboard analytics: per-question results with percentages and 95%
 * confidence intervals, NPS / CSAT / CES scores with intervals, numeric
 * summaries and histograms, word counts for open text, cross-tabs with a
 * chi-square test and column-proportion letters, and NPS by segment.
 * Filters are ordinary survey Conditions (the same JSON as display logic),
 * evaluated per response with the engine, so "click a bar to filter" and an
 * agent's filter mean exactly the same thing.
 */
import { allQuestions, choiceOptions, conditionQuestionIds, defaultLanguage, evaluate, isAnswerable, newContext, staticText, text, type ChoiceQuestion, type Condition, type Question, type Survey } from "@wexmira/schema";
import type { ExportResponse } from "./columns.js";
import { summarize, type CountRow, type QuestionStats } from "./stats.js";

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

/** Responses that match every filter (Conditions on answers, hidden fields and variables). */
export function filterResponses(survey: Survey, responses: ExportResponse[], filters: Condition[] = []): ExportResponse[] {
  if (!filters.length) return responses;
  // A filter on a question that doesn't exist would quietly match nothing and look like "no data".
  const known = new Set(allQuestions(survey).map((q) => q.id));
  for (const id of conditionQuestionIds(filters)) if (!known.has(id)) throw new Error(`Filter: no question '${id}'.`);
  return responses.filter((r) => {
    const ctx = newContext(survey, { answers: r.answers as never, hidden: r.hidden ?? {}, variables: (r.variables ?? {}) as never });
    return filters.every((f) => evaluate(f, ctx));
  });
}

// ---------------------------------------------------------------------------
// Statistics helpers (our own implementations)
// ---------------------------------------------------------------------------

/** Two-sided 95% critical value of Student's t (normal for large n). */
export function t95(df: number): number {
  const table = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042];
  if (df < 1) return NaN;
  if (df <= 30) return table[df - 1]!;
  if (df <= 60) return 2.042 - ((df - 30) / 30) * (2.042 - 2.0);
  if (df <= 120) return 2.0 - ((df - 60) / 60) * (2.0 - 1.98);
  return 1.96;
}

export interface NumericSummary {
  n: number;
  mean: number | null;
  sd: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
  /** 95% confidence interval of the mean. */
  ci: [number, number] | null;
}

export function numericSummary(xs: number[]): NumericSummary {
  const n = xs.length;
  if (!n) return { n, mean: null, sd: null, median: null, min: null, max: null, ci: null };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
  const s = [...xs].sort((a, b) => a - b);
  const median = n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2;
  const half = sd !== null ? t95(n - 1) * (sd / Math.sqrt(n)) : null;
  return { n, mean: round(mean), sd: sd === null ? null : round(sd), median: round(median), min: s[0]!, max: s[n - 1]!, ci: half === null ? null : [round(mean - half), round(mean + half)] };
}

/** Wilson score interval for a proportion, in percent. */
export function wilson(k: number, n: number): [number, number] | null {
  if (!n) return null;
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [round(Math.max(0, c - h) * 100, 1), round(Math.min(1, c + h) * 100, 1)];
}

/** NPS with a 95% interval (variance of promoter minus detractor shares). */
export function npsScore(values: number[]): { value: number | null; ci: [number, number] | null; promoters: number; passives: number; detractors: number; n: number } {
  const n = values.length;
  if (!n) return { value: null, ci: null, promoters: 0, passives: 0, detractors: 0, n };
  const pp = values.filter((v) => v >= 9).length / n;
  const pd = values.filter((v) => v <= 6).length / n;
  const nps = pp - pd;
  const se = Math.sqrt(Math.max(0, pp + pd - nps * nps) / n);
  return {
    value: round(nps * 100, 1),
    ci: [round(Math.max(-1, nps - 1.96 * se) * 100, 1), round(Math.min(1, nps + 1.96 * se) * 100, 1)],
    promoters: round(pp * 100, 1),
    passives: round((1 - pp - pd) * 100, 1),
    detractors: round(pd * 100, 1),
    n,
  };
}

/** Regularized lower incomplete gamma P(a, x) (series / continued fraction). */
function gammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  const lnGa = lnGamma(a);
  if (x < a + 1) {
    let sum = 1 / a;
    let del = sum;
    for (let ap = a, i = 0; i < 500; i++) {
      ap++;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-14) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - lnGa);
  }
  let b = x + 1 - a;
  let c = 1e300;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-14) break;
  }
  return 1 - Math.exp(-x + a * Math.log(x) - lnGa) * h;
}

function lnGamma(z: number): number {
  // Lanczos approximation (g = 7, n = 9)
  const g = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  z -= 1;
  let x = g[0]!;
  for (let i = 1; i < 9; i++) x += g[i]! / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

/** Upper tail p-value of a chi-square statistic. */
export function chiSquareP(chi2: number, df: number): number {
  if (df <= 0 || !Number.isFinite(chi2)) return NaN;
  return Math.max(0, Math.min(1, 1 - gammaP(df / 2, chi2 / 2)));
}

// ---------------------------------------------------------------------------
// Per-question analysis
// ---------------------------------------------------------------------------

export interface QuestionAnalysis extends QuestionStats {
  /** Responses in the base (after filters). */
  base: number;
  /** Counts with the share of those who answered and its 95% Wilson interval. */
  counts?: (CountRow & { percent: number; ci: [number, number] | null })[];
  numeric?: NumericSummary;
  histogram?: { from: number; to: number; count: number }[];
  nps?: ReturnType<typeof npsScore>;
  csat?: { value: number | null; ci: [number, number] | null; n: number };
  ces?: NumericSummary;
  words?: { word: string; count: number }[];
  texts?: { responseId: string; text: string; at: string | null }[];
}

const STOP = new Set(
  "a an and are as at be but by for from has have i in is it its me my not of on or our so that the their them they this to was we were what when which who will with you your very just really also too can it's i'm im dont don't no yes".split(" "),
);

/** Most frequent words in open text (Unicode letters and marks, plus the zero-width joiner/non-joiner, so Sinhala words such as "shri" (with a joiner) and Tamil words stay whole). */
export function wordCounts(texts: string[], limit = 60): { word: string; count: number }[] {
  const m = new Map<string, number>();
  for (const t of texts)
    for (const w of t.toLowerCase().split(/[^\p{L}\p{M}\p{N}\u200C\u200D'’-]+/u)) {
      const word = w.replace(/^['’\u200C\u200D-]+|['’\u200C\u200D-]+$/g, "");
      if (!word || STOP.has(word) || (/^[a-z]+$/.test(word) && word.length < 3) || /^\d+$/.test(word)) continue;
      m.set(word, (m.get(word) ?? 0) + 1);
    }
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([word, count]) => ({ word, count }));
}

function histogram(xs: number[], bins = 10): { from: number; to: number; count: number }[] {
  if (!xs.length) return [];
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  if (lo === hi) return [{ from: lo, to: hi, count: xs.length }];
  const step = (hi - lo) / bins;
  const out = Array.from({ length: bins }, (_, i) => ({ from: round(lo + i * step), to: round(lo + (i + 1) * step), count: 0 }));
  for (const x of xs) out[Math.min(bins - 1, Math.floor((x - lo) / step))]!.count++;
  return out;
}

const answered = (v: unknown) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0);

export interface AnalyzeOptions {
  filters?: Condition[];
  language?: string;
  /** Text answers per question in the text table. Default 50. */
  texts?: number;
}

/** Analyse one question, or every answerable question when questionIds is empty. */
export function analyze(survey: Survey, all: ExportResponse[], questionIds: string[] = [], opts: AnalyzeOptions = {}): { base: number; questions: QuestionAnalysis[] } {
  const responses = filterResponses(survey, all, opts.filters);
  const lang = opts.language ?? defaultLanguage(survey);
  const wanted = new Set(questionIds);
  for (const id of wanted) {
    const q = allQuestions(survey).find((x) => x.id === id);
    if (!q || !isAnswerable(q)) throw new Error(`No answerable question '${id}'.`);
  }
  const stats = summarize(survey, responses, { language: lang, samples: 0 }).filter((s) => !wanted.size || wanted.has(s.id));
  const byId = new Map(allQuestions(survey).map((q) => [q.id, q]));
  const questions = stats.map((s): QuestionAnalysis => {
    const q = byId.get(s.id)!;
    const raw = responses.map((r) => r.answers[q.id]).filter(answered);
    const out: QuestionAnalysis = { ...s, base: responses.length } as QuestionAnalysis;
    if (s.counts) {
      // Choice: % of those who answered the question (multiple choice can add up to more than 100).
      const n = s.kind === "choice" ? s.answered : raw.length;
      out.counts = s.counts.map((c) => ({ ...c, percent: n ? round((c.count / n) * 100, 1) : 0, ci: wilson(c.count, n) }));
    }
    const nums = raw.map(Number).filter((x) => Number.isFinite(x));
    if (s.kind === "scale") {
      out.numeric = numericSummary(nums);
      if (q.type === "slider" || q.type === "open_text") out.histogram = histogram(nums);
      if (q.type === "nps") out.nps = npsScore(nums);
      if (q.type === "csat") {
        const top = (q.scale ?? 5) === 3 ? 3 : 4;
        const k = nums.filter((x) => x >= top).length;
        out.csat = { value: nums.length ? round((k / nums.length) * 100, 1) : null, ci: wilson(k, nums.length), n: nums.length };
      }
      if (q.type === "ces") out.ces = numericSummary(nums);
    }
    if (s.kind === "text") {
      const texts = responses.filter((r) => answered(r.answers[q.id])).map((r) => ({ responseId: r.id, text: String(r.answers[q.id]), at: r.completedAt ?? r.startedAt }));
      out.words = q.type === "open_text" ? wordCounts(texts.map((t) => t.text)) : [];
      out.texts = texts.slice(-(opts.texts ?? 50)).reverse();
    }
    return out;
  });
  return { base: responses.length, questions };
}

// ---------------------------------------------------------------------------
// Cross-tabs
// ---------------------------------------------------------------------------

export interface Crosstab {
  row: { id: string; title: string };
  column: { id: string; title: string };
  rows: { id: string; label: string }[];
  columns: { id: string; label: string; letter: string; base: number }[];
  /** counts[r][c] */
  counts: number[][];
  /** Column percentages. */
  percents: number[][];
  /** higherThan[r][c]: letters of the columns this cell is significantly higher than (95%, two-proportion z-test). */
  higherThan: string[][][];
  total: number;
  chiSquare: { value: number; df: number; p: number } | null;
}

/** Categories of a question for cross-tabs: options, yes/no, scale points (NPS as promoter/passive/detractor groups). */
function categories(survey: Survey, q: Question, lang: string, npsGroups: boolean): { cats: { id: string; label: string }[]; of: (v: unknown) => string[] } {
  if (q.type === "nps" && npsGroups) {
    return {
      cats: [{ id: "detractor", label: "Detractors (0-6)" }, { id: "passive", label: "Passives (7-8)" }, { id: "promoter", label: "Promoters (9-10)" }],
      of: (v) => (typeof v === "number" ? [v >= 9 ? "promoter" : v >= 7 ? "passive" : "detractor"] : []),
    };
  }
  if ("options" in q && Array.isArray(q.options)) {
    const opts = choiceOptions(survey, q as ChoiceQuestion).map((o) => ({ id: o.id, label: staticText(text(o.label, lang)) }));
    if ("allowOther" in q && q.allowOther) opts.push({ id: "other", label: text("otherLabel" in q ? q.otherLabel : undefined, lang) || "Other" });
    return { cats: opts, of: (v) => (q.type === "ranking" ? (Array.isArray(v) && v.length ? [String(v[0])] : []) : Array.isArray(v) ? v.map(String) : v === undefined || v === null ? [] : [String(v)]) };
  }
  if (q.type === "boolean") return { cats: [{ id: "true", label: text(q.trueLabel, lang) || "Yes" }, { id: "false", label: text(q.falseLabel, lang) || "No" }], of: (v) => (typeof v === "boolean" ? [String(v)] : []) };
  const points =
    q.type === "nps" ? Array.from({ length: 11 }, (_, i) => i) : q.type === "rating" ? Array.from({ length: (q.max ?? 5) - (q.min ?? 1) + 1 }, (_, i) => i + (q.min ?? 1)) : q.type === "csat" || q.type === "ces" ? Array.from({ length: q.scale ?? (q.type === "csat" ? 5 : 7) }, (_, i) => i + 1) : null;
  if (points) return { cats: points.map((p) => ({ id: String(p), label: String(p) })), of: (v) => (typeof v === "number" ? [String(v)] : []) };
  throw new Error(`'${q.id}' (${q.type}) has no categories for a cross-tab. Use a choice, yes/no or scale question.`);
}

export function crosstab(survey: Survey, all: ExportResponse[], rowId: string, columnId: string, opts: { filters?: Condition[]; language?: string; npsGroups?: boolean } = {}): Crosstab {
  const lang = opts.language ?? defaultLanguage(survey);
  const find = (id: string) => {
    const q = allQuestions(survey).find((x) => x.id === id);
    if (!q || !isAnswerable(q)) throw new Error(`No answerable question '${id}'.`);
    return q;
  };
  const rq = find(rowId);
  const cq = find(columnId);
  const R = categories(survey, rq, lang, opts.npsGroups ?? true);
  const C = categories(survey, cq, lang, opts.npsGroups ?? true);
  const responses = filterResponses(survey, all, opts.filters);
  const counts = R.cats.map(() => C.cats.map(() => 0));
  const colBase = C.cats.map(() => 0);
  let total = 0;
  for (const r of responses) {
    const rv = R.of(r.answers[rowId]);
    const cv = C.of(r.answers[columnId]);
    if (!rv.length || !cv.length) continue;
    total++;
    for (const c of cv) {
      const ci = C.cats.findIndex((x) => x.id === c);
      if (ci < 0) continue;
      colBase[ci]!++;
      for (const v of rv) {
        const ri = R.cats.findIndex((x) => x.id === v);
        if (ri >= 0) counts[ri]![ci]!++;
      }
    }
  }
  const letters = C.cats.map((_, i) => String.fromCharCode(65 + (i % 26)) + (i >= 26 ? String(Math.floor(i / 26)) : ""));
  const percents = counts.map((row) => row.map((n, c) => (colBase[c] ? round((n / colBase[c]!) * 100, 1) : 0)));
  const higherThan = counts.map((row) =>
    row.map((n, c) =>
      letters.filter((_, o) => {
        if (o === c || !colBase[c] || !colBase[o]) return false;
        const p1 = n / colBase[c]!;
        const p2 = row[o]! / colBase[o]!;
        const p = (n + row[o]!) / (colBase[c]! + colBase[o]!);
        const se = Math.sqrt(p * (1 - p) * (1 / colBase[c]! + 1 / colBase[o]!));
        return se > 0 && (p1 - p2) / se > 1.96 && colBase[c]! >= 5 && colBase[o]! >= 5;
      }),
    ),
  );
  // Pearson chi-square on single-answer tables (multi-answer tables break independence, so no test).
  const single = !["multiple_choice", "tagbox"].includes(rq.type) && !["multiple_choice", "tagbox"].includes(cq.type) && !(rq.type === "image_picker" && rq.multiple) && !(cq.type === "image_picker" && cq.multiple);
  let chi: Crosstab["chiSquare"] = null;
  if (single && total > 0) {
    const rowTot = counts.map((r) => r.reduce((a, b) => a + b, 0));
    const keepR = rowTot.map((t) => t > 0);
    const keepC = colBase.map((t) => t > 0);
    let x2 = 0;
    counts.forEach((row, i) =>
      row.forEach((o, j) => {
        if (!keepR[i] || !keepC[j]) return;
        const e = (rowTot[i]! * colBase[j]!) / total;
        x2 += (o - e) ** 2 / e;
      }),
    );
    const df = (keepR.filter(Boolean).length - 1) * (keepC.filter(Boolean).length - 1);
    chi = df > 0 ? { value: round(x2, 3), df, p: round(chiSquareP(x2, df), 4) } : null;
  }
  return {
    row: { id: rowId, title: staticText(text("title" in rq ? rq.title : undefined, lang)) },
    column: { id: columnId, title: staticText(text("title" in cq ? cq.title : undefined, lang)) },
    rows: R.cats,
    columns: C.cats.map((c, i) => ({ ...c, letter: letters[i]!, base: colBase[i]! })),
    counts,
    percents,
    higherThan,
    total,
    chiSquare: chi,
  };
}

/** NPS (with 95% intervals) for each category of a segment question, plus the total. */
export function npsBySegment(survey: Survey, all: ExportResponse[], npsId: string, segmentId: string, opts: { filters?: Condition[]; language?: string } = {}) {
  const lang = opts.language ?? defaultLanguage(survey);
  const nq = allQuestions(survey).find((q) => q.id === npsId);
  if (!nq || nq.type !== "nps") throw new Error(`'${npsId}' is not an NPS question.`);
  const sq = allQuestions(survey).find((q) => q.id === segmentId);
  if (!sq || !isAnswerable(sq)) throw new Error(`No answerable question '${segmentId}'.`);
  const seg = categories(survey, sq, lang, true);
  const responses = filterResponses(survey, all, opts.filters);
  const scoreOf = (rs: ExportResponse[]) => npsScore(rs.map((r) => r.answers[npsId]).filter((v): v is number => typeof v === "number"));
  return {
    question: { id: npsId, title: staticText(text(nq.title, lang)) },
    segment: { id: segmentId, title: staticText(text("title" in sq ? sq.title : undefined, lang)) },
    total: scoreOf(responses),
    segments: seg.cats.map((c) => ({ ...c, ...scoreOf(responses.filter((r) => seg.of(r.answers[segmentId]).includes(c.id))) })),
  };
}
