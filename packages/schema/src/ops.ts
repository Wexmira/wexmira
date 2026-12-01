/**
 * Survey edit operations: small, pure, named changes to a survey document.
 * The MCP server exposes one tool per operation, and the builder UI will call
 * the same functions, so an agent and a person editing a survey always do
 * exactly the same thing. Every operation returns a new survey (the input is
 * never mutated) and throws OpError with a fix-it message on bad targets.
 * Callers run validateSurvey() on the result before saving.
 */
import type { Background, Condition, Ending, LogicRule, Page, Question, QuestionImage, QuestionType, Quota, Survey, Welcome } from "./survey.js";
import { QUESTION_TYPES, Question as QuestionSchema, SCHEMA_VERSION } from "./survey.js";

export class OpError extends Error {}

/** Partial update; null removes the key. */
type Patch<T> = { [K in keyof T]?: T[K] | null };

function clone<T>(v: T): T {
  return structuredClone(v);
}

/** Merge a patch; keys set to null are removed. */
function merge<T extends object>(target: T, patch: Record<string, unknown>): T {
  const out = { ...target } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else if (v !== undefined) out[k] = v;
  }
  return out as T;
}

function pageAt(s: Survey, pageId: string): { page: Page; index: number } {
  const index = s.pages.findIndex((p) => p.id === pageId);
  if (index < 0) throw new OpError(`No page '${pageId}'. Pages: ${s.pages.map((p) => p.id).join(", ")}.`);
  return { page: s.pages[index]!, index };
}

/** A list that holds questions: a page, a panel's questions or a dynamic panel's template. */
interface Container {
  id: string;
  kind: "page" | "panel" | "dynamic_panel";
  page: Page;
  list: Question[];
}

function containers(s: Survey): Container[] {
  return s.pages.flatMap((page) => [
    { id: page.id, kind: "page" as const, page, list: page.questions },
    ...page.questions.flatMap((q): Container[] =>
      q.type === "panel"
        ? [{ id: q.id, kind: "panel", page, list: q.questions as Question[] }]
        : q.type === "dynamic_panel"
          ? [{ id: q.id, kind: "dynamic_panel", page, list: q.template as Question[] }]
          : [],
    ),
  ]);
}

function containerAt(s: Survey, id: string): Container {
  const c = containers(s).find((x) => x.id === id);
  if (!c) throw new OpError(`No page, panel or dynamic panel '${id}'. Pages: ${s.pages.map((p) => p.id).join(", ")}.`);
  return c;
}

function questionAt(s: Survey, questionId: string): { page: Page; container: Container; list: Question[]; index: number; question: Question } {
  for (const container of containers(s)) {
    const index = container.list.findIndex((q) => q.id === questionId);
    if (index >= 0) return { page: container.page, container, list: container.list, index, question: container.list[index]! };
  }
  throw new OpError(`No question '${questionId}'.`);
}

function checkNesting(question: Question, into: Container): void {
  if (into.kind !== "page" && (question.type === "panel" || question.type === "dynamic_panel")) {
    throw new OpError(`A ${question.type} can't go inside ${into.kind} '${into.id}': panels don't nest. Put it on the page.`);
  }
}

function insertAt<T>(list: T[], item: T, index: number | undefined): void {
  if (index === undefined || index >= list.length) list.push(item);
  else list.splice(Math.max(0, index), 0, item);
}

/** Next free id like "p3" or "rule2" that no element of the survey uses. */
export function freeId(s: Survey, prefix: string): string {
  const used = new Set<string>(usedIds(s));
  for (let n = 1; ; n++) if (!used.has(`${prefix}${n}`)) return `${prefix}${n}`;
}

export function usedIds(s: Survey): string[] {
  return [
    ...s.pages.flatMap((p) => [p.id, ...(p.logic ?? []).flatMap((r) => (r.id ? [r.id] : []))]),
    ...containers(s).flatMap((c) => c.list.map((q) => q.id)),
    ...(s.endings ?? []).map((e) => e.id),
    ...(s.variables ?? []).map((v) => v.id),
    ...(s.hiddenFields ?? []).map((h) => h.id),
    ...(s.quotas ?? []).map((q) => q.id),
  ];
}

// ---------------------------------------------------------------------------
// Survey
// ---------------------------------------------------------------------------

export function newSurvey(title: Survey["title"], opts: { id?: string; defaultLanguage?: string } = {}): Survey {
  return {
    schemaVersion: SCHEMA_VERSION,
    ...(opts.id ? { id: opts.id } : {}),
    title,
    ...(opts.defaultLanguage ? { defaultLanguage: opts.defaultLanguage } : {}),
    pages: [{ id: "p1", questions: [{ id: "intro", type: "statement", title: title }] }],
    endings: [{ id: "thanks", kind: "complete", title: "Thank you!" }],
  };
}

export function updateSurvey(
  s: Survey,
  patch: Patch<Pick<Survey, "title" | "description" | "defaultLanguage" | "languages" | "settings" | "theme" | "metadata">>,
): Survey {
  return merge(clone(s), patch as Record<string, unknown>);
}

export function setWelcome(s: Survey, welcome: Welcome | null): Survey {
  const out = clone(s);
  if (welcome === null) delete out.welcome;
  else out.welcome = welcome;
  return out;
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

export function addPage(s: Survey, page: Page, opts: { after?: string; index?: number } = {}): Survey {
  const out = clone(s);
  const index = opts.after !== undefined ? pageAt(out, opts.after).index + 1 : opts.index;
  insertAt(out.pages, page, index);
  return out;
}

export function updatePage(s: Survey, pageId: string, patch: Patch<Omit<Page, "questions" | "logic">>): Survey {
  const out = clone(s);
  const { index, page } = pageAt(out, pageId);
  if ("questions" in patch || "logic" in patch) throw new OpError("Use the question and logic tools to change a page's questions or logic.");
  out.pages[index] = merge(page, patch as Record<string, unknown>);
  return out;
}

export function removePage(s: Survey, pageId: string): Survey {
  const out = clone(s);
  const { index } = pageAt(out, pageId);
  if (out.pages.length === 1) throw new OpError("A survey needs at least one page.");
  out.pages.splice(index, 1);
  return out;
}

export function movePage(s: Survey, pageId: string, toIndex: number): Survey {
  const out = clone(s);
  const { index, page } = pageAt(out, pageId);
  out.pages.splice(index, 1);
  insertAt(out.pages, page, toIndex);
  return out;
}

// ---------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------

/** Add a question to a page, a panel or a dynamic panel's template (containerId). */
export function addQuestion(s: Survey, containerId: string, question: Question, index?: number): Survey {
  const out = clone(s);
  const into = containerAt(out, containerId);
  checkNesting(question, into);
  insertAt(into.list, question, index);
  return out;
}

/** Patch a question. Changing type replaces type-specific fields, so pass the full new shape then. */
export function updateQuestion(s: Survey, questionId: string, patch: Record<string, unknown>): Survey {
  const out = clone(s);
  const { list, index, question } = questionAt(out, questionId);
  if ("id" in patch && patch.id !== questionId) throw new OpError("Changing an id breaks logic and exports. Use rename_id instead.");
  list[index] = merge(question, patch) as Question;
  return out;
}

export function removeQuestion(s: Survey, questionId: string): Survey {
  const out = clone(s);
  const { container, list, index } = questionAt(out, questionId);
  if (list.length === 1) throw new OpError(`'${questionId}' is the only item in ${container.kind} '${container.id}'. Remove the ${container.kind === "page" ? "page" : container.kind} instead.`);
  list.splice(index, 1);
  return out;
}

/** Move a question within or between pages, panels and dynamic panel templates. */
export function moveQuestion(s: Survey, questionId: string, toContainerId: string, index?: number): Survey {
  const out = clone(s);
  const from = questionAt(out, questionId);
  if (toContainerId === questionId) throw new OpError("A panel can't go inside itself.");
  const to = containerAt(out, toContainerId);
  checkNesting(from.question, to);
  if (from.list.length === 1 && from.container.id !== toContainerId) {
    throw new OpError(`Moving '${questionId}' would leave ${from.container.kind} '${from.container.id}' empty.`);
  }
  from.list.splice(from.index, 1);
  insertAt(to.list, from.question, index);
  return out;
}

/** Rename any id and update every reference to it (conditions, jumps, piping, quotas). */
export function renameId(s: Survey, from: string, to: string): Survey {
  if (!usedIds(s).includes(from)) throw new OpError(`No element with id '${from}'.`);
  if (usedIds(s).includes(to)) throw new OpError(`Id '${to}' is already used.`);
  return renameInDashboards(rewriteId(clone(s), from, to), from, to);
}

/** Saved dashboards (metadata.dashboards) name questions in plain lists and as chart keys too; rename those. */
function renameInDashboards(s: Survey, from: string, to: string): Survey {
  const list = (s.metadata as { dashboards?: unknown } | undefined)?.dashboards;
  if (!Array.isArray(list)) return s;
  const id = (v: unknown) => (v === from ? to : v);
  const dashboards = list.map((d) => {
    if (!d || typeof d !== "object") return d;
    const out = { ...(d as Record<string, unknown>) };
    if (Array.isArray(out.questions)) out.questions = out.questions.map(id);
    if (out.charts && typeof out.charts === "object") out.charts = Object.fromEntries(Object.entries(out.charts).map(([k, v]) => [id(k), v]));
    if (Array.isArray(out.crosstabs)) out.crosstabs = out.crosstabs.map((c: Record<string, unknown>) => ({ ...c, row: id(c.row), column: id(c.column) }));
    if (Array.isArray(out.npsSegments)) out.npsSegments = out.npsSegments.map((n: Record<string, unknown>) => ({ ...n, nps: id(n.nps), segment: id(n.segment) }));
    // Layout widgets: question and row are renamed with the other references; column and segment here.
    const items = (list: unknown): unknown =>
      Array.isArray(list) ? list.map((i: Record<string, unknown>) => (i && typeof i === "object" ? { ...i, ...("column" in i ? { column: id(i.column) } : {}), ...("segment" in i ? { segment: id(i.segment) } : {}), ...(Array.isArray(i.items) ? { items: items(i.items) } : {}) } : i)) : list;
    if (out.layout && typeof out.layout === "object") out.layout = { ...(out.layout as Record<string, unknown>), items: items((out.layout as { items?: unknown }).items) };
    return out;
  });
  return { ...s, metadata: { ...s.metadata, dashboards } };
}

/** Replace element id `from` with `to` everywhere inside a value (ids, references, piping, expressions). */
function rewriteId<T>(value: T, from: string, to: string): T {
  const pipe = new RegExp(`\\{\\{\\s*(q|var|hidden)\\.${from.replace(/[-]/g, "\\-")}\\s*\\}\\}`, "g");
  const refKeys = new Set(["id", "question", "variable", "hidden", "page", "ending", "row", "checkAfterPage"]);
  // Option, row, column, item and cell-option ids live in their own namespace: never rename those.
  const itemLists = new Set(["options", "rows", "columns", "items", "cellOptions"]);
  // Expression references: {from}, {q.from}, {var.from.sub}..., and pluck(list, 'from') field names.
  // Ids are [A-Za-z0-9_-] only, so they are safe inside a regular expression.
  const exprRef = new RegExp(String.raw`\{(\s*(?:(?:q|var|hidden)\.)?)` + from + String.raw`(?=[.}\s])`, "g");
  const pluckField = new RegExp(String.raw`(pluck\([^,()]*,\s*)(['"])` + from + String.raw`\2`, "gi");
  const walk = (v: unknown, key?: string, inItems = false): unknown => {
    if (typeof v === "string") {
      if (key !== undefined && refKeys.has(key) && v === from && !(inItems && key === "id")) return to;
      if (key === "expr" || key === "expression") return v.replace(exprRef, (_m, pre: string) => `{${pre}${to}`).replace(pluckField, (_m, pre: string, quote: string) => `${pre}${quote}${to}${quote}`);
      return v.replace(pipe, (_m, kind: string) => `{{${kind}.${to}}}`);
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, undefined, inItems));
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k, k === "id" ? inItems : itemLists.has(k))]));
    }
    return v;
  };
  return walk(value) as T;
}

// ---------------------------------------------------------------------------
// Duplicating
// ---------------------------------------------------------------------------

/** Ids defined inside a page or question (itself, panel/template questions, rules). */
function idsWithin(v: Page | Question): string[] {
  if ("questions" in v && !("type" in v)) {
    const page = v as Page;
    return [page.id, ...page.questions.flatMap((q) => idsWithin(q)), ...(page.logic ?? []).flatMap((r) => (r.id ? [r.id] : []))];
  }
  const q = v as Question;
  return [q.id, ...(q.type === "panel" ? q.questions : q.type === "dynamic_panel" ? q.template : []).map((c) => (c as Question).id)];
}

/** Copy with fresh ids (<id>_copy, <id>_copy2...); references inside the copy follow, references outside are kept. */
function withFreshIds<T extends Page | Question>(s: Survey, item: T, first?: string): T {
  const used = new Set(usedIds(s));
  let out = clone(item);
  for (const [i, id] of idsWithin(item).entries()) {
    let next = i === 0 && first ? first : `${id}_copy`.slice(0, 64);
    if (used.has(next)) {
      if (i === 0 && first) throw new OpError(`Id '${first}' is already used.`);
      for (let n = 2; used.has(next); n++) next = `${id}_copy${n}`.slice(0, 64);
    }
    used.add(next);
    out = rewriteId(out, id, next);
  }
  return out;
}

/** Duplicate a page right after itself (or at index). */
export function duplicatePage(s: Survey, pageId: string, opts: { newId?: string; index?: number } = {}): Survey {
  const out = clone(s);
  const { page, index } = pageAt(out, pageId);
  insertAt(out.pages, withFreshIds(out, page, opts.newId), opts.index ?? index + 1);
  return out;
}

/** Duplicate a question right after itself in the same page, panel or template. */
export function duplicateQuestion(s: Survey, questionId: string, opts: { newId?: string } = {}): Survey {
  const out = clone(s);
  const { list, index, question } = questionAt(out, questionId);
  list.splice(index + 1, 0, withFreshIds(out, question, opts.newId));
  return out;
}

// ---------------------------------------------------------------------------
// Display logic, routing (skip logic, branching)
// ---------------------------------------------------------------------------

/** Set or clear (condition null) showIf on a page or question. */
export function setShowIf(s: Survey, targetId: string, condition: Condition | null): Survey {
  const out = clone(s);
  const page = out.pages.find((p) => p.id === targetId);
  const item: { showIf?: Condition } = page ?? questionAt(out, targetId).question;
  if (condition === null) delete item.showIf;
  else item.showIf = condition;
  return out;
}

export function addLogicRule(s: Survey, pageId: string, rule: LogicRule, index?: number): Survey {
  const out = clone(s);
  const { page } = pageAt(out, pageId);
  // update/remove/move find a rule by id, so a second rule with the same id could never be edited on its own
  if (rule.id && out.pages.some((p) => (p.logic ?? []).some((r) => r.id === rule.id)))
    throw new OpError(`Logic rule id '${rule.id}' is already used. Pick another id or leave it out to get one.`);
  const withId: LogicRule = rule.id ? rule : { id: freeId(out, "rule"), ...rule };
  page.logic = page.logic ?? [];
  insertAt(page.logic, withId, index);
  return out;
}

function ruleAt(s: Survey, ruleId: string): { page: Page; index: number } {
  for (const page of s.pages) {
    const index = (page.logic ?? []).findIndex((r) => r.id === ruleId);
    if (index >= 0) return { page, index };
  }
  throw new OpError(`No logic rule '${ruleId}'. Use list_logic to see rule ids.`);
}

export function updateLogicRule(s: Survey, ruleId: string, patch: Partial<Pick<LogicRule, "if" | "then">>): Survey {
  const out = clone(s);
  const { page, index } = ruleAt(out, ruleId);
  page.logic![index] = merge(page.logic![index]!, patch);
  return out;
}

export function removeLogicRule(s: Survey, ruleId: string): Survey {
  const out = clone(s);
  const { page, index } = ruleAt(out, ruleId);
  page.logic!.splice(index, 1);
  if (page.logic!.length === 0) delete page.logic;
  return out;
}

export function moveLogicRule(s: Survey, ruleId: string, toIndex: number): Survey {
  const out = clone(s);
  const { page, index } = ruleAt(out, ruleId);
  const [rule] = page.logic!.splice(index, 1);
  insertAt(page.logic!, rule!, toIndex);
  return out;
}

/** Every routing rule and display condition, flattened for agents to read. */
export function listLogic(s: Survey): {
  rules: { id: string | undefined; page: string; order: number; if: Condition; then: LogicRule["then"] }[];
  showIf: { target: string; kind: "page" | "question"; condition: Condition }[];
} {
  const rules = s.pages.flatMap((p) => (p.logic ?? []).map((r, order) => ({ id: r.id, page: p.id, order, if: r.if, then: r.then })));
  const showIf = [
    ...s.pages.flatMap((p) => (p.showIf ? [{ target: p.id, kind: "page" as const, condition: p.showIf }] : [])),
    ...containers(s).flatMap((c) => c.list.flatMap((q) => (q.showIf ? [{ target: q.id, kind: "question" as const, condition: q.showIf }] : []))),
  ];
  return { rules, showIf };
}

// ---------------------------------------------------------------------------
// Endings, quotas, variables, hidden fields (upsert by id)
// ---------------------------------------------------------------------------

function upsert<T extends { id: string }>(list: T[] | undefined, item: T): T[] {
  const out = [...(list ?? [])];
  const i = out.findIndex((x) => x.id === item.id);
  if (i >= 0) out[i] = item;
  else out.push(item);
  return out;
}

function removeById<T extends { id: string }>(list: T[] | undefined, id: string, what: string): T[] | undefined {
  if (!(list ?? []).some((x) => x.id === id)) throw new OpError(`No ${what} '${id}'.`);
  const out = list!.filter((x) => x.id !== id);
  return out.length ? out : undefined;
}

function setList<K extends "endings" | "quotas" | "variables" | "hiddenFields">(s: Survey, key: K, list: Survey[K]): Survey {
  const out = clone(s);
  if (list === undefined) delete out[key];
  else out[key] = list;
  return out;
}

export const upsertEnding = (s: Survey, e: Ending) => setList(s, "endings", upsert(s.endings, e));
export const removeEnding = (s: Survey, id: string) => setList(s, "endings", removeById(s.endings, id, "ending"));
export const upsertQuota = (s: Survey, q: Quota) => setList(s, "quotas", upsert(s.quotas, q));
export const removeQuota = (s: Survey, id: string) => setList(s, "quotas", removeById(s.quotas, id, "quota"));
export const upsertVariable = (s: Survey, v: NonNullable<Survey["variables"]>[number]) => setList(s, "variables", upsert(s.variables, v));
export const removeVariable = (s: Survey, id: string) => setList(s, "variables", removeById(s.variables, id, "variable"));
export const upsertHiddenField = (s: Survey, h: NonNullable<Survey["hiddenFields"]>[number]) =>
  setList(s, "hiddenFields", upsert(s.hiddenFields, h));
export const removeHiddenField = (s: Survey, id: string) => setList(s, "hiddenFields", removeById(s.hiddenFields, id, "hidden field"));

// ---------------------------------------------------------------------------
// Translations
// ---------------------------------------------------------------------------

type Path = (string | number)[];

const QUESTION_TEXTS = [
  "title", "description", "placeholder", "minLabel", "maxLabel", "otherLabel", "commentLabel", "trueLabel", "falseLabel",
  "selectAllLabel", "addRowLabel", "addLabel", "removeLabel", "panelTitle", "alt",
] as const;

/**
 * Every translatable text with a readable key: survey.title, welcome.message,
 * <pageId>.title, <questionId>.title, <questionId>.options.<optionId>,
 * <questionId>.rows.<rowId>, <questionId>.columns.<columnId>(.options.<id>),
 * <questionId>.items.<itemId>, <questionId>.validators.<n>, <endingId>.message...
 */
export function textKeys(s: Survey): { key: string; path: Path }[] {
  const out: { key: string; path: Path }[] = [];
  const add = (key: string, path: Path, value: unknown) => {
    if (typeof value === "string" || (value && typeof value === "object" && !Array.isArray(value))) out.push({ key, path });
  };
  add("survey.title", ["title"], s.title);
  add("survey.description", ["description"], s.description);
  if (s.welcome) for (const f of ["title", "message", "buttonLabel"] as const) add(`welcome.${f}`, ["welcome", f], s.welcome[f]);
  const question = (q: Record<string, any>, path: Path) => {
    for (const f of QUESTION_TEXTS) add(`${q.id}.${f}`, [...path, f], q[f]);
    if (q.validation?.patternMessage) add(`${q.id}.patternMessage`, [...path, "validation", "patternMessage"], q.validation.patternMessage);
    for (const list of ["options", "rows", "items", "cellOptions"] as const) {
      (q[list] as { id: string; label: unknown }[] | undefined)?.forEach((o, i) => add(`${q.id}.${list}.${o.id}`, [...path, list, i, "label"], o.label));
    }
    (q.columns as { id: string; label: unknown; options?: { id: string; label: unknown }[] }[] | undefined)?.forEach((c, i) => {
      add(`${q.id}.columns.${c.id}`, [...path, "columns", i, "label"], c.label);
      c.options?.forEach((o, oi) => add(`${q.id}.columns.${c.id}.options.${o.id}`, [...path, "columns", i, "options", oi, "label"], o.label));
    });
    (q.validators as { message: unknown }[] | undefined)?.forEach((v, i) => add(`${q.id}.validators.${i}`, [...path, "validators", i, "message"], v.message));
    if (q.image) add(`${q.id}.image.alt`, [...path, "image", "alt"], q.image.alt);
    for (const nested of ["questions", "template"] as const) (q[nested] as Record<string, any>[] | undefined)?.forEach((c, i) => question(c, [...path, nested, i]));
  };
  s.pages.forEach((p, pi) => {
    add(`${p.id}.title`, ["pages", pi, "title"], p.title);
    add(`${p.id}.description`, ["pages", pi, "description"], p.description);
    p.questions.forEach((q, qi) => question(q, ["pages", pi, "questions", qi]));
  });
  s.endings?.forEach((e, i) => {
    add(`${e.id}.title`, ["endings", i, "title"], e.title);
    add(`${e.id}.message`, ["endings", i, "message"], e.message);
    screen(e.id, ["endings", i], e);
  });
  if (s.welcome) screen("welcome", ["welcome"], s.welcome);
  if (s.closedPage) {
    add("closedPage.title", ["closedPage", "title"], s.closedPage.title);
    add("closedPage.message", ["closedPage", "message"], s.closedPage.message);
    screen("closedPage", ["closedPage"], s.closedPage);
  }
  const h = s.theme?.header;
  if (h) for (const f of ["title", "subtitle"] as const) add(`theme.header.${f}`, ["theme", "header", f], h[f]);
  const f = s.theme?.footer;
  if (f) {
    add("theme.footer.text", ["theme", "footer", "text"], f.text);
    f.links?.forEach((l, i) => add(`theme.footer.links.${i}`, ["theme", "footer", "links", i, "label"], l.label));
  }
  return out;

  // Rich screens (welcome, end, closed): picture alt text, blocks and buttons.
  function screen(prefix: string, path: Path, x: { image?: { alt: unknown }; blocks?: Record<string, unknown>[]; buttons?: { label: unknown }[] }) {
    if (x.image) add(`${prefix}.image.alt`, [...path, "image", "alt"], x.image.alt);
    x.blocks?.forEach((b, i) => {
      for (const k of ["text", "label", "alt", "caption", "doneText"]) add(`${prefix}.blocks.${i}.${k}`, [...path, "blocks", i, k], b[k]);
    });
    x.buttons?.forEach((b, i) => add(`${prefix}.buttons.${i}`, [...path, "buttons", i, "label"], b.label));
  }
}

function getAt(root: unknown, path: Path): unknown {
  return path.reduce<unknown>((v, k) => (v as Record<string | number, unknown> | undefined)?.[k], root);
}

/** Each text in the default language next to its translation (null when missing). */
export function getTranslations(s: Survey, language: string): { key: string; source: string; translation: string | null }[] {
  const def = s.defaultLanguage ?? "en";
  return textKeys(s).map(({ key, path }) => {
    const v = getAt(s, path) as string | Record<string, string>;
    const source = typeof v === "string" ? v : (v[def] ?? Object.values(v)[0] ?? "");
    const translation = typeof v === "string" ? (language === def ? v : null) : (v[language] ?? null);
    return { key, source, translation };
  });
}

/** Set translations by key (see textKeys). Adds the language to survey.languages. */
export function setTranslations(s: Survey, language: string, texts: Record<string, string>): Survey {
  const out = clone(s);
  const def = out.defaultLanguage ?? "en";
  const keys = new Map(textKeys(out).map((k) => [k.key, k.path]));
  const unknown = Object.keys(texts).filter((k) => !keys.has(k));
  if (unknown.length) throw new OpError(`Unknown text keys: ${unknown.slice(0, 5).join(", ")}. Use get_translations to list the keys.`);
  for (const [key, value] of Object.entries(texts)) {
    const path = keys.get(key)!;
    const parent = getAt(out, path.slice(0, -1)) as Record<string | number, unknown>;
    const last = path[path.length - 1]!;
    const cur = parent[last] as string | Record<string, string>;
    parent[last] = typeof cur === "string" ? (language === def ? value : { [def]: cur, [language]: value }) : { ...cur, [language]: value };
  }
  const langs = out.languages ?? [def];
  if (!langs.includes(language)) out.languages = [...langs, language];
  return out;
}

// ---------------------------------------------------------------------------
// Outline (compact view for agents)
// ---------------------------------------------------------------------------

/** One line per element: cheap for an agent to read before editing. */
export function outline(s: Survey): string {
  const t = (v: unknown) => (typeof v === "string" ? v : v && typeof v === "object" ? (Object.values(v)[0] as string) : "");
  const lines: string[] = [`Survey: ${t(s.title)}${s.id ? ` (${s.id})` : ""}`];
  if (s.welcome && s.welcome.enabled !== false) lines.push(`Welcome: ${t(s.welcome.title)}`);
  s.pages.forEach((p, pi) => {
    lines.push(`Page ${pi + 1} ${p.id}${p.title ? `: ${t(p.title)}` : ""}${p.showIf ? " [showIf]" : ""}`);
    const line = (q: Question, indent: string) =>
      lines.push(`${indent}- ${q.id} (${q.type})${"required" in q && q.required ? "*" : ""}: ${t("title" in q ? q.title : "")}${q.showIf ? " [showIf]" : ""}`);
    for (const q of p.questions) {
      line(q, "  ");
      if (q.type === "panel") for (const c of q.questions) line(c as Question, "      ");
      if (q.type === "dynamic_panel") for (const c of q.template) line(c as Question, "      per entry ");
    }
    for (const r of p.logic ?? []) lines.push(`  > rule ${r.id ?? "(no id)"}: ${r.then.map((a) => (a.type === "jumpTo" ? `jump ${a.page}` : a.type === "end" ? `end ${a.ending ?? ""}` : a.type === "setAnswer" ? `prefill ${a.question}` : `set ${a.variable}`)).join(", ")}`);
  });
  for (const e of s.endings ?? []) lines.push(`Ending ${e.id} (${e.kind ?? "complete"}): ${t(e.title)}`);
  for (const q of s.quotas ?? []) lines.push(`Quota ${q.id}: limit ${q.limit}${q.checkAfterPage ? `, checked after ${q.checkAfterPage}` : ""}${q.ending ? ` -> ${q.ending}` : ""}`);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Question templates and type conversion (Creator toolbox and converter)
// ---------------------------------------------------------------------------

const SAMPLE_IMAGE = (n: number) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" fill="#dde3f0"/><text x="80" y="68" font-family="sans-serif" font-size="20" text-anchor="middle" fill="#41506b">${n}</text></svg>`)}`;

const opts = (n: number, prefix = "Option") => Array.from({ length: n }, (_, i) => ({ id: `opt${i + 1}`, label: `${prefix} ${i + 1}` }));

/**
 * A new question of any type with the least it needs to be valid (two options,
 * a row and columns, a template question...). The Creator's toolbox and
 * convert_question use it. ids inside (panel children) are made unique.
 */
export function questionTemplate(s: Survey, type: QuestionType, opts2: { id?: string; title?: string } = {}): Question {
  const id = opts2.id ?? freeId(s, "q");
  const title = opts2.title ?? "New question";
  const child = () => freeIdExcept(s, "q", [id]);
  const q: Record<string, unknown> = { id, type, title };
  switch (type) {
    case "single_choice":
    case "multiple_choice":
    case "ranking":
    case "tagbox":
      q.options = opts(type === "ranking" ? 3 : 2);
      break;
    case "dropdown":
      q.options = opts(3);
      break;
    case "image_picker":
      q.options = [1, 2].map((n) => ({ id: `opt${n}`, label: `Picture ${n}`, imageUrl: SAMPLE_IMAGE(n) }));
      break;
    case "matrix":
      q.rows = [{ id: "row1", label: "Row 1" }, { id: "row2", label: "Row 2" }];
      q.columns = [1, 2, 3, 4, 5].map((n) => ({ id: `c${n}`, label: String(n), value: n }));
      break;
    case "matrix_dropdown":
      q.rows = [{ id: "row1", label: "Row 1" }, { id: "row2", label: "Row 2" }];
      q.columns = [{ id: "col1", label: "Column 1", cellType: "dropdown" }, { id: "col2", label: "Column 2", cellType: "text" }];
      q.cellOptions = opts(3, "Choice");
      break;
    case "matrix_dynamic":
      q.columns = [{ id: "col1", label: "Name", cellType: "text" }, { id: "col2", label: "Number", cellType: "number" }];
      break;
    case "multiple_text":
      q.items = [{ id: "item1", label: "Item 1" }, { id: "item2", label: "Item 2" }];
      break;
    case "image":
      delete q.title;
      q.imageUrl = SAMPLE_IMAGE(1);
      q.alt = title;
      break;
    case "expression":
      q.expression = "0";
      break;
    case "panel":
      q.questions = [{ id: child(), type: "open_text", title: "Question in the panel" }];
      break;
    case "dynamic_panel":
      q.template = [{ id: child(), type: "open_text", title: "Question asked for each entry" }];
      break;
  }
  return q as Question;
}

function freeIdExcept(s: Survey, prefix: string, taken: string[]): string {
  const used = new Set<string>([...usedIds(s), ...taken]);
  for (let n = 1; ; n++) if (!used.has(`${prefix}${n}`)) return `${prefix}${n}`;
}

const shapeOf = (type: QuestionType) => QuestionSchema.options.find((o) => o.shape.type.value === type)!.shape as Record<string, unknown>;

/**
 * Change a question's type, keeping what fits the new type: title, texts,
 * conditions and validators always; options between choice types (pictures
 * get a placeholder image); rows between matrices; a panel's questions become
 * a dynamic panel's template and back. Answers already collected stay with
 * their published version.
 */
export function convertQuestion(s: Survey, questionId: string, type: QuestionType): Survey {
  const out = clone(s);
  const { list, index, question, container } = questionAt(out, questionId);
  if (question.type === type) return out;
  if (!(QUESTION_TYPES as string[]).includes(type)) throw new OpError(`Unknown type '${type}'. Types: ${QUESTION_TYPES.join(", ")}.`);
  const isPanel = (t: string) => t === "panel" || t === "dynamic_panel";
  if (isPanel(question.type) !== isPanel(type)) throw new OpError(`A ${question.type} can only become a ${question.type === "panel" ? "dynamic_panel" : question.type === "dynamic_panel" ? "panel" : "question of another type"}.`);
  checkNesting({ type } as Question, container);
  const fresh = questionTemplate(out, type, { id: question.id, title: "title" in question && question.title !== undefined ? (typeof question.title === "string" ? question.title : "") : "New question" }) as Record<string, unknown>;
  const shape = shapeOf(type);
  const old = question as Record<string, unknown>;
  const next: Record<string, unknown> = { ...fresh };
  for (const [k, v] of Object.entries(old)) {
    if (k === "type" || !(k in shape)) continue;
    if (["options", "columns", "rows", "items", "questions", "template"].includes(k)) continue;
    // Answer-shaped fields don't carry over between types.
    if (["defaultValue", "correctAnswer", "min", "max", "style", "scale"].includes(k)) continue;
    next[k] = v;
  }
  if (Array.isArray(old.options) && "options" in shape) {
    next.options = (old.options as Record<string, unknown>[]).map((o, i) => {
      const { imageUrl, ...rest } = o;
      return type === "image_picker" ? { ...rest, imageUrl: typeof imageUrl === "string" ? imageUrl : SAMPLE_IMAGE(i + 1) } : rest;
    });
  }
  if (Array.isArray(old.rows) && "rows" in shape) next.rows = old.rows;
  if (question.type === "panel" && type === "dynamic_panel") next.template = question.questions;
  if (question.type === "dynamic_panel" && type === "panel") next.questions = question.template;
  if (question.type === "panel" && type === "dynamic_panel" && !("title" in old)) next.title = "Entries";
  list[index] = next as Question;
  return out;
}

// ---------------------------------------------------------------------------
// Look: backgrounds, themes, designed screens, pictures
// ---------------------------------------------------------------------------

/** Deep merge for design patches: objects merge key by key, null removes a key, lists and other values replace. */
export function deepMerge<T>(target: T | undefined, patch: Record<string, unknown>): T {
  const out = { ...((target ?? {}) as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v === null) delete out[k];
    else if (typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) {
      const merged = deepMerge(out[k] as Record<string, unknown>, v as Record<string, unknown>);
      if (Object.keys(merged as object).length) out[k] = merged;
      else delete out[k];
    } else out[k] = v;
  }
  return out as T;
}

/** Change the survey's theme: patch merges into it (null removes a key); replace: true starts from an empty theme. */
export function updateTheme(s: Survey, patch: Record<string, unknown>, opts: { replace?: boolean } = {}): Survey {
  const out = clone(s);
  const next = deepMerge<Record<string, unknown>>(opts.replace ? {} : (out.theme as Record<string, unknown>), patch);
  if (Object.keys(next).length) out.theme = next as Survey["theme"];
  else delete out.theme;
  return out;
}

export type BackgroundTarget = "survey" | "page" | "welcome" | "ending" | "closed" | "header";
export const BACKGROUND_TARGETS: BackgroundTarget[] = ["survey", "page", "welcome", "ending", "closed", "header"];

/** Set (or remove with null) a background: the survey's (theme), a page's, the welcome page's, an end page's, the closed page's or the header band's. */
export function setBackground(s: Survey, target: BackgroundTarget, background: Background | null, targetId?: string): Survey {
  const set = <T extends object>(o: T): T => {
    const x = { ...o } as Record<string, unknown>;
    if (background === null) delete x.background;
    else x.background = background;
    return x as T;
  };
  const out = clone(s);
  switch (target) {
    case "survey":
      return updateTheme(out, { background });
    case "header":
      return updateTheme(out, { header: { background } });
    case "page": {
      if (!targetId) throw new OpError("Give targetId: the page id.");
      const { index } = pageAt(out, targetId);
      out.pages[index] = set(out.pages[index]!);
      return out;
    }
    case "welcome":
      if (!out.welcome) throw new OpError("The survey has no welcome page yet: add one with design_welcome_page (or set_welcome_page) first.");
      out.welcome = set(out.welcome);
      return out;
    case "ending": {
      if (!targetId) throw new OpError(`Give targetId: the end page id (${(out.endings ?? []).map((e) => e.id).join(", ") || "none yet"}).`);
      const i = (out.endings ?? []).findIndex((e) => e.id === targetId);
      if (i < 0) throw new OpError(`No end page '${targetId}'. End pages: ${(out.endings ?? []).map((e) => e.id).join(", ") || "none"}.`);
      out.endings![i] = set(out.endings![i]!);
      return out;
    }
    case "closed": {
      const next = set(out.closedPage ?? {});
      if (Object.keys(next).length) out.closedPage = next;
      else delete out.closedPage;
      return out;
    }
  }
}

/** Design the welcome page: patch merges into it (creating it when missing, which needs a title); null removes a field. */
export function designWelcome(s: Survey, patch: Record<string, unknown>, opts: { replace?: boolean } = {}): Survey {
  const out = clone(s);
  if ((!out.welcome || opts.replace) && !patch.title) throw new OpError(opts.replace ? "replace needs the whole welcome page, title included." : "The survey has no welcome page yet: give a title to create it.");
  out.welcome = deepMerge(opts.replace ? undefined : out.welcome, patch);
  return out;
}

/** Design an end page by id: patch merges into it (a new one needs a title; kind defaults to complete). */
export function designEnding(s: Survey, endingId: string, patch: Record<string, unknown>, opts: { replace?: boolean } = {}): Survey {
  const out = clone(s);
  const list = out.endings ?? [];
  const i = list.findIndex((e) => e.id === endingId);
  if ((i < 0 || opts.replace) && !patch.title) throw new OpError(opts.replace ? "replace needs the whole end page, title included." : `No end page '${endingId}' yet: give a title (and kind) to create it.`);
  // A new end page is a thank-you page unless the patch says otherwise.
  const next = deepMerge<Ending>(i >= 0 && !opts.replace ? list[i] : ({ id: endingId, ...(i < 0 ? { kind: "complete" } : {}) } as Ending), patch);
  next.id = endingId;
  if (i >= 0) list[i] = next;
  else list.push(next);
  out.endings = list;
  return out;
}

/** Design the closed page (survey closed, past its close date or at its response limit); null removes it. */
export function designClosedPage(s: Survey, patch: Record<string, unknown> | null, opts: { replace?: boolean } = {}): Survey {
  const out = clone(s);
  if (patch === null) delete out.closedPage;
  else {
    const next = deepMerge<NonNullable<Survey["closedPage"]>>(opts.replace ? undefined : out.closedPage, patch);
    if (Object.keys(next).length) out.closedPage = next;
    else delete out.closedPage;
  }
  return out;
}

/** Put a picture in a question's header (null removes it). */
export function setQuestionImage(s: Survey, questionId: string, image: QuestionImage | null): Survey {
  const out = clone(s);
  const { list, index, question } = questionAt(out, questionId);
  if (question.type === "panel" || question.type === "image") throw new OpError(question.type === "image" ? `'${questionId}' is an image block: change its imageUrl with update_question.` : "Panels have no header picture: put an image block in the panel.");
  const q = { ...question } as Record<string, unknown>;
  if (image === null) delete q.image;
  else q.image = image;
  list[index] = q as Question;
  return out;
}

/** Set the picture of an image_picker option, adding the option when it is new (other choice types: convert the question to image_picker first). */
export function setOptionImage(s: Survey, questionId: string, optionId: string, imageUrl: string, label?: Survey["title"]): Survey {
  const out = clone(s);
  const { list, index, question } = questionAt(out, questionId);
  if (question.type !== "image_picker") throw new OpError(`'${questionId}' is a ${question.type}: only image_picker options have pictures. Use convert_question to make it an image_picker first.`);
  const options = question.options.map((o) => ({ ...o }));
  const o = options.find((x) => x.id === optionId);
  if (o) {
    o.imageUrl = imageUrl;
    if (label !== undefined) o.label = label;
  } else options.push({ id: optionId, label: label ?? optionId, imageUrl });
  list[index] = { ...question, options } as Question;
  return out;
}

/** Media library ids a survey uses (/media/<id> anywhere in it). */
export function mediaIds(s: unknown): string[] {
  const ids = new Set<string>();
  for (const m of JSON.stringify(s).matchAll(/\/media\/([A-Za-z0-9_-]{1,64})/g)) ids.add(m[1]!);
  return [...ids];
}

/** Every /media/<id> reference in a survey or theme, with its JSON path ($.pages[0].questions[1].image.url). */
export function mediaRefs(s: unknown): { id: string; path: string }[] {
  const out: { id: string; path: string }[] = [];
  const walk = (v: unknown, path: string) => {
    if (typeof v === "string") for (const m of v.matchAll(/\/media\/([A-Za-z0-9_-]{1,64})/g)) out.push({ id: m[1]!, path });
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
  };
  walk(s, "$");
  return out;
}

/** The design parts of a survey (for templates): theme, welcome page, end pages and closed page. */
export const DESIGN_PARTS = ["theme", "welcome", "endings", "closedPage"] as const;
export type DesignPart = (typeof DESIGN_PARTS)[number];

export function designOf(s: Survey, parts: readonly DesignPart[] = DESIGN_PARTS): Partial<Pick<Survey, DesignPart>> {
  const out: Record<string, unknown> = {};
  for (const p of parts) if (s[p] !== undefined) out[p] = clone(s[p]);
  return out as Partial<Pick<Survey, DesignPart>>;
}

/**
 * Apply a saved design (template) to a survey. Theme, welcome and closed page
 * replace the survey's; end pages are matched by id (same id: replaced, new
 * ids: added, the survey's other end pages stay, so logic that ends at them
 * keeps working).
 */
export function applyDesign(s: Survey, design: Partial<Pick<Survey, DesignPart>>, parts: readonly DesignPart[] = DESIGN_PARTS): Survey {
  let out = clone(s);
  for (const p of parts) {
    const v = design[p];
    if (v === undefined) continue;
    if (p === "endings") for (const e of v as Ending[]) out = upsertEnding(out, clone(e));
    else (out as Record<string, unknown>)[p] = clone(v);
  }
  return out;
}
