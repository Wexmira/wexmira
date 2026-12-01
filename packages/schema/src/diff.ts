/**
 * What changed between two survey documents (two published versions, or a
 * version and the draft): pages, questions, endings, quotas, variables,
 * hidden fields, settings, theme and the welcome page, each with the fields
 * that differ. Used by compare_versions, the version history page and the
 * "unpublished changes" badge.
 */
import { pageItems } from "./engine.js";
import type { Survey } from "./survey.js";

export type ChangeArea = "survey" | "settings" | "theme" | "welcome" | "closedPage" | "page" | "question" | "ending" | "quota" | "variable" | "hiddenField";

export interface FieldChange {
  path: string;
  before?: unknown;
  after?: unknown;
}

export interface SurveyChange {
  area: ChangeArea;
  /** Id of the page, question, ending, quota, variable or hidden field. */
  id?: string;
  change: "added" | "removed" | "changed" | "moved";
  /** Question text, page or ending title (default language), to make the list readable. */
  label?: string;
  fields?: FieldChange[];
  /** For moved questions and pages: where it was and where it is now. */
  from?: string;
  to?: string;
}

export interface SurveyDiff {
  same: boolean;
  summary: { added: number; removed: number; changed: number; moved: number };
  changes: SurveyChange[];
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const json = (v: unknown) => JSON.stringify(v ?? null);

/** Long values are cut so a diff stays small enough for an agent's context. */
function short(v: unknown): unknown {
  if (v === undefined) return undefined;
  const s = json(v);
  return s.length > 400 ? `${s.slice(0, 380)}… (${s.length} characters)` : v;
}

const text = (v: unknown, lang: string): string | undefined => {
  if (typeof v === "string") return v;
  if (isObj(v)) return String(v[lang] ?? Object.values(v)[0] ?? "") || undefined;
  return undefined;
};

/** Field-level differences of two plain objects; nested objects are opened up, arrays compared whole. */
export function fieldChanges(a: unknown, b: unknown, skip: string[] = [], prefix = ""): FieldChange[] {
  const out: FieldChange[] = [];
  const A = isObj(a) ? a : {};
  const B = isObj(b) ? b : {};
  for (const k of [...new Set([...Object.keys(A), ...Object.keys(B)])].sort()) {
    if (!prefix && skip.includes(k)) continue;
    const path = prefix ? `${prefix}.${k}` : k;
    if (isObj(A[k]) && isObj(B[k])) out.push(...fieldChanges(A[k], B[k], [], path));
    else if (json(A[k]) !== json(B[k])) out.push({ path, ...(A[k] !== undefined ? { before: short(A[k]) } : {}), ...(B[k] !== undefined ? { after: short(B[k]) } : {}) });
  }
  return out;
}

/** Items with ids (endings, quotas, variables, hidden fields): added, removed and changed ones. */
function byId(area: ChangeArea, a: Obj[] | undefined, b: Obj[] | undefined, lang: string): SurveyChange[] {
  const A = new Map((a ?? []).map((x) => [String(x.id), x]));
  const B = new Map((b ?? []).map((x) => [String(x.id), x]));
  const out: SurveyChange[] = [];
  const label = (x: Obj) => text(x.title, lang) ?? text(x.label, lang);
  for (const [id, x] of A) if (!B.has(id)) out.push({ area, id, change: "removed", ...(label(x) ? { label: label(x)! } : {}) });
  for (const [id, x] of B) {
    const before = A.get(id);
    if (!before) out.push({ area, id, change: "added", ...(label(x) ? { label: label(x)! } : {}) });
    else {
      const fields = fieldChanges(before, x);
      if (fields.length) out.push({ area, id, change: "changed", ...(label(x) ? { label: label(x)! } : {}), fields });
    }
  }
  return out;
}

/** Ids that keep their place relative to each other: the order of the common ids in a and in b. */
function movedIds(a: string[], b: string[]): Set<string> {
  const common = new Set(a.filter((x) => b.includes(x)));
  const A = a.filter((x) => common.has(x));
  const B = b.filter((x) => common.has(x));
  // Longest common subsequence: everything outside it counts as moved.
  const n = A.length;
  const dp = Array.from({ length: n + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i]![j] = A[i] === B[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const keep = new Set<string>();
  for (let i = 0, j = 0; i < n && j < n; ) {
    if (A[i] === B[j]) {
      keep.add(A[i]!);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return new Set(A.filter((x) => !keep.has(x)));
}

export function compareSurveys(a: Survey, b: Survey): SurveyDiff {
  const lang = b.defaultLanguage ?? a.defaultLanguage ?? "en";
  const changes: SurveyChange[] = [];

  // Survey-level fields (title, languages, ...), then settings, theme and welcome as their own areas.
  const top = fieldChanges(a, b, ["pages", "endings", "quotas", "variables", "hiddenFields", "settings", "theme", "welcome", "closedPage", "$schema", "id"]);
  if (top.length) changes.push({ area: "survey", change: "changed", fields: top });
  for (const area of ["settings", "theme", "welcome", "closedPage"] as const) {
    const A = a[area] as unknown;
    const B = b[area] as unknown;
    if (json(A) === json(B)) continue;
    changes.push({ area, change: A === undefined ? "added" : B === undefined ? "removed" : "changed", fields: fieldChanges(A, B) });
  }

  // Pages: added, removed, moved, and their own fields (not the questions, which follow).
  const pagesA = new Map(a.pages.map((p) => [p.id, p]));
  const pagesB = new Map(b.pages.map((p) => [p.id, p]));
  const pageMoves = movedIds(a.pages.map((p) => p.id), b.pages.map((p) => p.id));
  for (const p of a.pages) if (!pagesB.has(p.id)) changes.push({ area: "page", id: p.id, change: "removed", ...(text(p.title, lang) ? { label: text(p.title, lang)! } : {}) });
  b.pages.forEach((p, i) => {
    const before = pagesA.get(p.id);
    const label = text(p.title, lang);
    if (!before) return void changes.push({ area: "page", id: p.id, change: "added", ...(label ? { label } : {}) });
    const fields = fieldChanges(before, p, ["questions"]);
    if (fields.length) changes.push({ area: "page", id: p.id, change: "changed", ...(label ? { label } : {}), fields });
    if (pageMoves.has(p.id)) changes.push({ area: "page", id: p.id, change: "moved", ...(label ? { label } : {}), from: `position ${a.pages.indexOf(before) + 1}`, to: `position ${i + 1}` });
  });

  // Questions, panels opened up: where each one lives (page, panel) and its fields.
  const where = (s: Survey) => {
    const m = new Map<string, { q: Obj; page: string; panel?: string }>();
    for (const p of s.pages) for (const it of pageItems(p)) m.set(it.q.id, { q: it.q as unknown as Obj, page: p.id, ...(it.panel ? { panel: it.panel.id } : {}) });
    return m;
  };
  const QA = where(a);
  const QB = where(b);
  const place = (x: { page: string; panel?: string }) => (x.panel ? `${x.page} / ${x.panel}` : x.page);
  const orderIn = (s: Survey, container: string) => s.pages.flatMap((p) => pageItems(p).filter((it) => place({ page: p.id, ...(it.panel ? { panel: it.panel.id } : {}) }) === container).map((it) => it.q.id));
  for (const [id, x] of QA) if (!QB.has(id)) changes.push({ area: "question", id, change: "removed", ...(text(x.q.title, lang) ? { label: text(x.q.title, lang)! } : {}) });
  const reordered = new Map<string, Set<string>>();
  for (const [id, x] of QB) {
    const before = QA.get(id);
    const label = text(x.q.title, lang);
    if (!before) {
      changes.push({ area: "question", id, change: "added", ...(label ? { label } : {}), to: place(x) });
      continue;
    }
    const fields = fieldChanges(before.q, x.q, x.q.type === "panel" ? ["questions"] : []);
    if (fields.length) changes.push({ area: "question", id, change: "changed", ...(label ? { label } : {}), fields });
    if (place(before) !== place(x)) changes.push({ area: "question", id, change: "moved", ...(label ? { label } : {}), from: place(before), to: place(x) });
    else {
      const c = place(x);
      if (!reordered.has(c)) reordered.set(c, movedIds(orderIn(a, c), orderIn(b, c)));
      if (reordered.get(c)!.has(id)) changes.push({ area: "question", id, change: "moved", ...(label ? { label } : {}), from: `${c}, position ${orderIn(a, c).indexOf(id) + 1}`, to: `${c}, position ${orderIn(b, c).indexOf(id) + 1}` });
    }
  }

  changes.push(...byId("ending", a.endings as Obj[] | undefined, b.endings as Obj[] | undefined, lang));
  changes.push(...byId("quota", a.quotas as Obj[] | undefined, b.quotas as Obj[] | undefined, lang));
  changes.push(...byId("variable", a.variables as Obj[] | undefined, b.variables as Obj[] | undefined, lang));
  changes.push(...byId("hiddenField", a.hiddenFields as Obj[] | undefined, b.hiddenFields as Obj[] | undefined, lang));

  const summary = { added: 0, removed: 0, changed: 0, moved: 0 };
  for (const c of changes) summary[c.change]++;
  return { same: changes.length === 0, summary, changes };
}

/** Whether two survey documents are the same apart from key order and the $schema/id fields. */
export function sameSurvey(a: Survey, b: Survey): boolean {
  return compareSurveys(a, b).same;
}
