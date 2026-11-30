/**
 * Survey edit operations: small, pure, named changes to a survey document.
 * The MCP server exposes one tool per operation, and the builder UI will call
 * the same functions, so an agent and a person editing a survey always do
 * exactly the same thing. Every operation returns a new survey (the input is
 * never mutated) and throws OpError with a fix-it message on bad targets.
 * Callers run validateSurvey() on the result before saving.
 */
import type { Condition, Ending, LogicRule, Page, Question, Quota, Survey, Welcome } from "./survey.js";
import { SCHEMA_VERSION } from "./survey.js";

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
  return walk(clone(s)) as Survey;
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
    for (const r of p.logic ?? []) lines.push(`  > rule ${r.id ?? "(no id)"}: ${r.then.map((a) => (a.type === "jumpTo" ? `jump ${a.page}` : a.type === "end" ? `end ${a.ending ?? ""}` : `set ${a.variable}`)).join(", ")}`);
  });
  for (const e of s.endings ?? []) lines.push(`Ending ${e.id} (${e.kind ?? "complete"}): ${t(e.title)}`);
  for (const q of s.quotas ?? []) lines.push(`Quota ${q.id}: limit ${q.limit}${q.checkAfterPage ? `, checked after ${q.checkAfterPage}` : ""}${q.ending ? ` -> ${q.ending}` : ""}`);
  return lines.join("\n");
}
