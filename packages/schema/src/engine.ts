/**
 * The survey engine: pure functions shared by the server, the respondent
 * renderer and the MCP server. No I/O here, so it runs in Node and browsers.
 */
import {
  OTHER_OPTION_ID,
  type AnswerValue,
  type Condition,
  type Ending,
  type Option,
  type Page,
  type Question,
  type Survey,
} from "./survey.js";
import { evalExpr, isEmptyValue, truthy, type ExprScope } from "./expression.js";

export type Answers = Record<string, AnswerValue>;

export type VariableValue = string | number | boolean | null;

export interface RunContext {
  answers: Answers;
  variables: Record<string, VariableValue>;
  hidden: Record<string, string>;
  language: string;
  /** Clock for today()/age() in expressions; default the real time. */
  now?: Date;
}

export type AnswerableQuestion = Exclude<Question, { type: "statement" }>;

export function isAnswerable(q: Question): q is AnswerableQuestion {
  return q.type !== "statement";
}

export function allQuestions(survey: Survey): Question[] {
  return survey.pages.flatMap((p) => p.questions);
}

export function findQuestion(survey: Survey, id: string): Question | undefined {
  return allQuestions(survey).find((q) => q.id === id);
}

export function defaultLanguage(survey: Survey): string {
  return survey.defaultLanguage ?? "en";
}

/** Resolve LocalizedText for a language, falling back to the default, then any text. */
export function text(value: string | Record<string, string> | undefined, lang: string, fallbackLang = "en"): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  return value[lang] ?? value[fallbackLang] ?? Object.values(value)[0] ?? "";
}

export function initialVariables(survey: Survey): RunContext["variables"] {
  const vars: RunContext["variables"] = {};
  for (const v of survey.variables ?? []) vars[v.id] = v.initial ?? (v.type === "number" ? 0 : "");
  return vars;
}

export function newContext(survey: Survey, init: Partial<RunContext> = {}): RunContext {
  const ctx: RunContext = {
    answers: init.answers ?? {},
    variables: { ...initialVariables(survey), ...(init.variables ?? {}) },
    hidden: init.hidden ?? {},
    language: init.language ?? defaultLanguage(survey),
    ...(init.now ? { now: init.now } : {}),
  };
  refreshCalculated(survey, ctx);
  return ctx;
}

// ---------------------------------------------------------------------------
// Expressions and calculated values
// ---------------------------------------------------------------------------

/** What expressions can read in this run: answers, variables, hidden fields. */
export function exprScope(ctx: RunContext): ExprScope {
  return {
    get: (kind, id) => (kind === "q" ? ctx.answers[id] : kind === "var" ? ctx.variables[id] : kind === "hidden" ? ctx.hidden[id] : undefined),
    getAuto: (id) => (id in ctx.answers ? ctx.answers[id] : id in ctx.variables ? ctx.variables[id] : ctx.hidden[id]),
    ...(ctx.now ? { now: ctx.now } : {}),
  };
}

function toVariable(type: "number" | "text", v: unknown): VariableValue {
  if (type === "number") {
    if (isEmptyValue(v)) return null;
    const n = typeof v === "boolean" ? Number(v) : Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return isEmptyValue(v) ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
}

/** Recompute calculated variables (those with an expression), in declaration order. */
export function refreshCalculated(survey: Survey, ctx: RunContext): void {
  for (const v of survey.variables ?? []) {
    if (v.expression !== undefined) ctx.variables[v.id] = toVariable(v.type, evalExpr(v.expression, exprScope(ctx)));
  }
}

// ---------------------------------------------------------------------------
// Piping
// ---------------------------------------------------------------------------

const PIPE_RE = /\{\{\s*(q|var|hidden)\.([A-Za-z][A-Za-z0-9_-]*)\s*\}\}/g;

/** Every piping reference in a string, e.g. [{ kind: "q", id: "name" }]. */
export function pipingRefs(s: string): { kind: "q" | "var" | "hidden"; id: string }[] {
  return [...s.matchAll(PIPE_RE)].map((m) => ({ kind: m[1] as "q" | "var" | "hidden", id: m[2]! }));
}

/** Human-readable form of an answer (option labels instead of ids). */
export function displayAnswer(survey: Survey, q: Question, value: AnswerValue | undefined, lang: string): string {
  if (value === undefined) return "";
  const fb = defaultLanguage(survey);
  if ("options" in q) {
    const options = choiceOptions(survey, q);
    const label = (id: string) => text(options.find((o) => o.id === id)?.label ?? id, lang, fb);
    if (Array.isArray(value)) return value.map(label).join(", ");
    if (typeof value === "string") return label(value);
  }
  if (typeof value === "object" && !Array.isArray(value)) return JSON.stringify(value);
  return Array.isArray(value) ? value.join(", ") : String(value);
}

/** Replace {{q.id}}, {{var.id}}, {{hidden.id}} with values. Unknown tokens become "". */
export function pipe(survey: Survey, s: string, ctx: RunContext): string {
  return s.replace(PIPE_RE, (_, kind: string, id: string) => {
    if (kind === "q") {
      const q = findQuestion(survey, id);
      return q ? displayAnswer(survey, q, ctx.answers[id], ctx.language) : "";
    }
    if (kind === "var") return String(ctx.variables[id] ?? "");
    return ctx.hidden[id] ?? "";
  });
}

/** Localise and pipe in one step: what the respondent actually sees. */
export function render(survey: Survey, value: string | Record<string, string> | undefined, ctx: RunContext): string {
  return pipe(survey, text(value, ctx.language, defaultLanguage(survey)), ctx);
}

// ---------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------

const isEmpty = isEmptyValue;

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : v === undefined ? [] : [v];
}

function compare(left: unknown, op: string, right: unknown): boolean {
  switch (op) {
    case "answered":
      return !isEmpty(left);
    case "notAnswered":
      return isEmpty(left);
  }
  if (isEmpty(left)) return op === "notEquals" || op === "notContains" || op === "includesNone";
  const rights = asArray(right);
  const lefts = asArray(left);
  switch (op) {
    case "equals":
      return Array.isArray(left) ? lefts.length === rights.length && rights.every((r) => lefts.includes(r)) : left === right || String(left) === String(right);
    case "notEquals":
      return !compare(left, "equals", right);
    case "gt":
      return Number(left) > Number(right);
    case "gte":
      return Number(left) >= Number(right);
    case "lt":
      return Number(left) < Number(right);
    case "lte":
      return Number(left) <= Number(right);
    case "between":
      return Number(left) >= Number(rights[0]) && Number(left) <= Number(rights[1]);
    case "contains":
      return Array.isArray(left) ? rights.every((r) => lefts.includes(r)) : String(left).toLowerCase().includes(String(right).toLowerCase());
    case "notContains":
      return !compare(left, "contains", right);
    case "includesAny":
      return rights.some((r) => lefts.includes(r));
    case "includesAll":
      return rights.every((r) => lefts.includes(r));
    case "includesNone":
      return !rights.some((r) => lefts.includes(r));
    default:
      return false;
  }
}

export function evaluate(cond: Condition, ctx: RunContext): boolean {
  if ("all" in cond) return cond.all.every((c) => evaluate(c, ctx));
  if ("any" in cond) return cond.any.some((c) => evaluate(c, ctx));
  if ("not" in cond) return !evaluate(cond.not, ctx);
  if ("question" in cond) {
    let left: unknown = ctx.answers[cond.question];
    if (cond.row !== undefined && left && typeof left === "object" && !Array.isArray(left)) {
      left = (left as Record<string, unknown>)[cond.row];
    }
    return compare(left, cond.op, cond.value);
  }
  if ("expr" in cond) return truthy(evalExpr(cond.expr, exprScope(ctx)));
  if ("variable" in cond) return compare(ctx.variables[cond.variable], cond.op, cond.value);
  return compare(ctx.hidden[cond.hidden], cond.op, cond.value);
}

export function isVisible(item: { showIf?: Condition | undefined }, ctx: RunContext): boolean {
  return item.showIf === undefined || evaluate(item.showIf, ctx);
}

/** A disabled (read-only) question keeps its defaultValue and is never required. */
export function isEnabled(q: Question, ctx: RunContext): boolean {
  return !("enableIf" in q) || q.enableIf === undefined || evaluate(q.enableIf, ctx);
}

export function isRequired(q: Question, ctx: RunContext): boolean {
  if (!isAnswerable(q) || !isEnabled(q, ctx)) return false;
  return q.required === true || (q.requiredIf !== undefined && evaluate(q.requiredIf, ctx));
}

type ChoiceQuestion = Extract<Question, { options: Option[] }>;

/**
 * The options of a choice question. Carried-forward options (optionsFrom)
 * come first, then the question's own. Without a context: every option that
 * can ever appear (exports, labels). With a context: only those offered to
 * this respondent (carry-forward mode and option showIf applied).
 */
export function choiceOptions(survey: Survey, q: ChoiceQuestion, ctx?: RunContext, seen: Set<string> = new Set()): Option[] {
  let carried: Option[] = [];
  if (q.optionsFrom && !seen.has(q.id)) {
    seen.add(q.id);
    const src = findQuestion(survey, q.optionsFrom.question);
    if (src && "options" in src) {
      carried = choiceOptions(survey, src, ctx, seen).map((o) => ({ id: o.id, label: o.label, ...(o.value !== undefined ? { value: o.value } : {}) }));
      if (ctx) {
        const mode = q.optionsFrom.mode ?? "selected";
        const picked = asArray(ctx.answers[src.id]);
        if (mode !== "all") carried = carried.filter((o) => picked.includes(o.id) === (mode === "selected"));
      }
    }
  }
  const all = [...carried, ...q.options];
  return ctx ? all.filter((o) => isVisible(o, ctx)) : all;
}

// ---------------------------------------------------------------------------
// Answer validation
// ---------------------------------------------------------------------------

function scaleRange(q: Question): [number, number] | null {
  switch (q.type) {
    case "rating":
      return [q.min ?? 1, q.max ?? 5];
    case "nps":
      return [0, 10];
    case "csat":
      return [1, q.scale ?? 5];
    case "ces":
      return [1, q.scale ?? 7];
    default:
      return null;
  }
}

/**
 * Returns an error message, or null when the answer is acceptable. With a
 * run context, the question's expression validators run too.
 */
export function validateAnswer(
  q: Question,
  value: AnswerValue | undefined,
  otherText?: string,
  ctx?: RunContext,
  survey?: Survey,
): string | null {
  const options = "options" in q ? (survey ? choiceOptions(survey, q, ctx) : q.options) : [];
  const required = ctx ? isRequired(q, ctx) : isAnswerable(q) && q.required === true;
  const msg = checkShape(q, value, otherText, options, required);
  if (msg !== null || ctx === undefined || isEmpty(value) || !("validators" in q)) return msg;
  for (const v of q.validators ?? []) {
    if (!truthy(evalExpr(v.expr, exprScope(ctx)))) return text(v.message, ctx.language) || "Invalid answer";
  }
  return null;
}

function checkShape(q: Question, value: AnswerValue | undefined, otherText: string | undefined, options: Option[], required: boolean): string | null {
  if (q.type === "statement") return value === undefined ? null : "Statements take no answer";
  if (isEmpty(value)) return required ? "This question is required" : null;

  const optionIds = new Set(options.map((o) => o.id));
  const allowOther = "allowOther" in q && q.allowOther === true;
  const okOption = (id: unknown) =>
    typeof id === "string" && (optionIds.has(id) || (allowOther && id === OTHER_OPTION_ID));

  switch (q.type) {
    case "single_choice":
    case "dropdown":
      if (!okOption(value)) return "Unknown option";
      if (value === OTHER_OPTION_ID && isEmpty(otherText) && required) return "Please describe 'Other'";
      return null;
    case "multiple_choice": {
      if (!Array.isArray(value) || !value.every(okOption)) return "Expected a list of option ids";
      if (new Set(value).size !== value.length) return "Duplicate options";
      if (q.minSelect !== undefined && value.length < q.minSelect) return `Choose at least ${q.minSelect}`;
      if (q.maxSelect !== undefined && value.length > q.maxSelect) return `Choose at most ${q.maxSelect}`;
      const exclusive = options.filter((o) => o.exclusive).map((o) => o.id);
      if (value.length > 1 && value.some((v) => exclusive.includes(v))) return "An exclusive option cannot be combined";
      return null;
    }
    case "ranking": {
      if (!Array.isArray(value) || !value.every(okOption)) return "Expected option ids in rank order";
      if (new Set(value).size !== value.length) return "Each option can be ranked once";
      const need = Math.min(q.rankTop ?? options.length, options.length);
      if (value.length !== need) return `Rank ${need} options`;
      return null;
    }
    case "rating":
    case "nps":
    case "csat":
    case "ces": {
      const [min, max] = scaleRange(q)!;
      if (typeof value !== "number" || !Number.isInteger(value)) return "Expected a whole number";
      if (value < min || value > max) return `Expected ${min} to ${max}`;
      return null;
    }
    case "matrix": {
      if (typeof value !== "object" || Array.isArray(value)) return "Expected { rowId: columnId }";
      const rows = new Set(q.rows.map((r) => r.id));
      const cols = new Set(q.columns.map((c) => c.id));
      for (const [row, col] of Object.entries(value)) {
        if (!rows.has(row)) return `Unknown row ${row}`;
        const picked = Array.isArray(col) ? col : [col];
        if (!q.multiple && Array.isArray(col)) return "One column per row";
        if (!picked.every((c) => cols.has(c))) return `Unknown column in row ${row}`;
      }
      if (required && q.requireAllRows !== false && Object.keys(value).length < rows.size) return "Answer every row";
      return null;
    }
    case "open_text": {
      const v = q.validation;
      if (q.inputType === "number") {
        const n = typeof value === "number" ? value : Number(value);
        if (Number.isNaN(n)) return "Expected a number";
        if (v?.min !== undefined && n < v.min) return `Minimum ${v.min}`;
        if (v?.max !== undefined && n > v.max) return `Maximum ${v.max}`;
        return null;
      }
      if (typeof value !== "string") return "Expected text";
      if (v?.minLength !== undefined && value.length < v.minLength) return `At least ${v.minLength} characters`;
      if (v?.maxLength !== undefined && value.length > v.maxLength) return `At most ${v.maxLength} characters`;
      if (v?.pattern !== undefined && !new RegExp(v.pattern).test(value)) return "Invalid format";
      if (q.inputType === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return "Invalid email";
      if (q.inputType === "url" && !/^https?:\/\/\S+$/.test(value)) return "Invalid URL";
      if (q.inputType === "phone" && !/^\+?[0-9 ()-]{6,20}$/.test(value)) return "Invalid phone number";
      return null;
    }
    case "date": {
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "Expected YYYY-MM-DD";
      if (q.minDate && value < q.minDate) return `On or after ${q.minDate}`;
      if (q.maxDate && value > q.maxDate) return `On or before ${q.maxDate}`;
      return null;
    }
    case "file_upload": {
      if (!Array.isArray(value)) return "Expected file ids";
      if (value.length > (q.maxFiles ?? 1)) return `At most ${q.maxFiles ?? 1} files`;
      return null;
    }
    case "boolean":
      return typeof value === "boolean" ? null : "Expected true or false";
  }
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

export type Step = { kind: "page"; pageId: string } | { kind: "end"; endingId: string | null };

export function defaultEnding(survey: Survey, kind: NonNullable<Ending["kind"]> = "complete"): string | null {
  const endings = survey.endings ?? [];
  const byKind = (k: string) => endings.find((e) => (e.kind ?? "complete") === k);
  if (kind === "complete") return (byKind("complete") ?? endings[0])?.id ?? null;
  if (kind === "quota_full") return (byKind("quota_full") ?? byKind("screenout"))?.id ?? null;
  return byKind(kind)?.id ?? null;
}

/** First visible page from an index onwards. */
function visibleFrom(survey: Survey, index: number, ctx: RunContext): Step {
  for (let i = index; i < survey.pages.length; i++) {
    const page = survey.pages[i]!;
    if (isVisible(page, ctx)) return { kind: "page", pageId: page.id };
  }
  return { kind: "end", endingId: defaultEnding(survey) };
}

export function firstStep(survey: Survey, ctx: RunContext): Step {
  return visibleFrom(survey, 0, ctx);
}

/**
 * After a page is answered: apply its logic (mutating ctx.variables) and
 * return the next step. Validation (validate.ts) guarantees jumps go forward,
 * so a run always terminates.
 */
export function nextStep(survey: Survey, pageId: string, ctx: RunContext): Step {
  const index = survey.pages.findIndex((p) => p.id === pageId);
  if (index < 0) throw new Error(`Unknown page ${pageId}`);
  const page = survey.pages[index]!;
  let target: Step | null = null;
  for (const rule of page.logic ?? []) {
    if (!evaluate(rule.if, ctx)) continue;
    for (const action of rule.then) {
      if (action.type === "setVariable") {
        const cur = ctx.variables[action.variable];
        const type = survey.variables?.find((v) => v.id === action.variable)?.type ?? "text";
        ctx.variables[action.variable] =
          action.expr !== undefined
            ? toVariable(type, evalExpr(action.expr, exprScope(ctx)))
            : action.add !== undefined
              ? Number(cur ?? 0) + action.add
              : (action.value ?? "");
        refreshCalculated(survey, ctx);
      } else if (target === null && action.type === "jumpTo") {
        const to = survey.pages.findIndex((p) => p.id === action.page);
        target = visibleFrom(survey, to, ctx);
      } else if (target === null && action.type === "end") {
        target = { kind: "end", endingId: action.ending ?? defaultEnding(survey) };
      }
    }
  }
  return target ?? visibleFrom(survey, index + 1, ctx);
}

export interface PageIssue {
  pageId: string;
  questionId: string;
  message: string;
}

/** Validate the visible questions of one page. */
export function validatePage(page: Page, ctx: RunContext, otherText: Record<string, string> = {}, survey?: Survey): PageIssue[] {
  const issues: PageIssue[] = [];
  for (const q of page.questions) {
    if (!isVisible(q, ctx) || !isEnabled(q, ctx)) continue;
    const msg = validateAnswer(q, ctx.answers[q.id], otherText[q.id], ctx, survey);
    if (msg) issues.push({ pageId: page.id, questionId: q.id, message: msg });
  }
  return issues;
}

export interface RunResult {
  path: string[];
  ending: string | null;
  finished: boolean;
  variables: RunContext["variables"];
  issues: PageIssue[];
  /** The answers the run accepted: what the server stores. */
  answers: Answers;
  /** Answers given to questions the respondent never saw or could not change (dropped on save). */
  unreachable: string[];
  /** Quotas this response counts towards (only when it completed without a quota screenout). */
  quotas: string[];
  /** Set when a full quota ended the run. */
  quotaFull?: string;
}

export interface RunInput {
  answers: Answers;
  hidden?: Record<string, string>;
  otherText?: Record<string, string>;
  language?: string;
  /** Completed responses per quota id, from the database. Omit to ignore quota limits. */
  quotaCounts?: Record<string, number>;
  /** Clock for date expressions (tests, replays). */
  now?: Date;
}

/**
 * Take the answers of one visited page into the run, in question order, so
 * display conditions on the same page see the answers above them. Answers to
 * hidden questions (and to pages never visited) are never taken: they can't
 * influence logic, quotas or calculations.
 */
function absorbPage(survey: Survey, page: Page, given: Answers, ctx: RunContext): void {
  for (const q of page.questions) {
    if (!isVisible(q, ctx)) continue;
    // A disabled question is read-only: its default stands, whatever was sent.
    const value = isEnabled(q, ctx) ? given[q.id] : "defaultValue" in q ? q.defaultValue : undefined;
    if (value === undefined) continue;
    ctx.answers[q.id] = value;
    refreshCalculated(survey, ctx);
  }
}

/**
 * Replay a whole response through the survey: which pages were seen, which
 * ending was reached, the final variables, and every validation issue.
 * The server uses this to accept a submitted response; the MCP preview tool
 * uses it to let an agent test its branching.
 * With finished=false it stops quietly at the first page whose required
 * answers are missing (a partial response).
 */
export function run(survey: Survey, input: RunInput, finished = true): RunResult {
  const ctx = newContext(survey, { ...input, answers: {} });
  const path: string[] = [];
  const issues: PageIssue[] = [];
  const done = (ending: string | null, ok: boolean, quotaFull?: string): RunResult => ({
    path,
    ending,
    finished: ok,
    variables: ctx.variables,
    issues,
    answers: ctx.answers,
    unreachable: Object.keys(input.answers).filter((id) => ctx.answers[id] !== input.answers[id]),
    quotas: ok && quotaFull === undefined ? matchingQuotas(survey, ctx) : [],
    ...(quotaFull !== undefined ? { quotaFull } : {}),
  });
  let step = firstStep(survey, ctx);
  let guard = 0;
  while (step.kind === "page" && guard++ <= survey.pages.length) {
    const pageId = step.pageId;
    const page = survey.pages.find((p) => p.id === pageId)!;
    path.push(page.id);
    absorbPage(survey, page, input.answers, ctx);
    const pageIssues = validatePage(page, ctx, input.otherText, survey);
    if (pageIssues.length) {
      if (finished) issues.push(...pageIssues);
      return done(null, false);
    }
    if (input.quotaCounts) {
      const full = fullQuota(survey, ctx, input.quotaCounts, page.id);
      if (full) return done(full.ending, true, full.quota);
    }
    step = nextStep(survey, page.id, ctx);
  }
  if (input.quotaCounts) {
    const full = fullQuota(survey, ctx, input.quotaCounts);
    if (full) return done(full.ending, true, full.quota);
  }
  return done(step.kind === "end" ? step.endingId : null, true);
}

// ---------------------------------------------------------------------------
// Quotas
// ---------------------------------------------------------------------------

/** Quotas a completed response counts towards. */
export function matchingQuotas(survey: Survey, ctx: RunContext): string[] {
  return (survey.quotas ?? []).filter((q) => evaluate(q.when, ctx)).map((q) => q.id);
}

/**
 * The first active, full quota this respondent falls into, and the ending to
 * show. With afterPage, only quotas whose checkAfterPage is that page are
 * checked (early exit); without it every active quota is checked (end of survey).
 * counts = completed responses per quota id.
 */
export function fullQuota(
  survey: Survey,
  ctx: RunContext,
  counts: Record<string, number>,
  afterPage?: string,
): { quota: string; ending: string | null } | undefined {
  for (const quota of survey.quotas ?? []) {
    if (quota.active === false) continue;
    if (afterPage !== undefined && quota.checkAfterPage !== afterPage) continue;
    if ((counts[quota.id] ?? 0) >= quota.limit && evaluate(quota.when, ctx)) {
      return { quota: quota.id, ending: quota.ending ?? defaultEnding(survey, "quota_full") };
    }
  }
  return undefined;
}
