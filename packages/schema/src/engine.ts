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
import { scoreQuiz, type QuizResult } from "./quiz.js";
import { shuffle } from "./random.js";
import { rankingLimits, rankingMessage } from "./limits.js";

export type Answers = Record<string, AnswerValue>;

export type VariableValue = string | number | boolean | null;

export interface RunContext {
  answers: Answers;
  variables: Record<string, VariableValue>;
  hidden: Record<string, string>;
  language: string;
  /** Clock for today()/age() in expressions; default the real time. */
  now?: Date;
  /** IANA time zone whose calendar date today()/age() use; default survey.settings.timeZone, then the server's. */
  timeZone?: string;
  /** Quiz score so far, readable as {quiz.score} etc. */
  quiz?: QuizResult;
  /** Answers pre-filled by setAnswer rules, used when the respondent sends none. */
  prefill?: Answers;
}

/** Questions that have a value (everything except statement, image and panel blocks). */
export type AnswerableQuestion = Exclude<Question, { type: "statement" | "image" | "panel" }>;
export type PanelQuestion = Extract<Question, { type: "panel" }>;
export type DynamicPanel = Extract<Question, { type: "dynamic_panel" }>;
/** Questions the respondent fills in (answerable, minus computed expression blocks). */
export type InputQuestion = Exclude<AnswerableQuestion, { type: "expression" }>;

export function isAnswerable(q: Question): q is AnswerableQuestion {
  return q.type !== "statement" && q.type !== "image" && q.type !== "panel";
}

export function isInput(q: Question): q is InputQuestion {
  return isAnswerable(q) && q.type !== "expression";
}

export interface PageItem {
  q: Question;
  /** Set for questions inside a panel. */
  panel?: PanelQuestion;
}

/** A page's questions in order with panels opened up: the panel, then its questions. */
export function pageItems(page: Page): PageItem[] {
  return page.questions.flatMap((q): PageItem[] => (q.type === "panel" ? [{ q }, ...q.questions.map((c) => ({ q: c as Question, panel: q }))] : [{ q }]));
}

/**
 * Every question of the survey in order, panels opened up. Questions inside
 * dynamic panel templates are not included: they are answered per entry and
 * live inside the dynamic panel's answer.
 */
export function allQuestions(survey: Survey): Question[] {
  return survey.pages.flatMap((p) => pageItems(p).map((i) => i.q));
}

function itemVisible(item: PageItem, ctx: RunContext): boolean {
  return (!item.panel || isVisible(item.panel, ctx)) && isVisible(item.q, ctx);
}

function itemEnabled(item: PageItem, ctx: RunContext): boolean {
  return (!item.panel || isEnabled(item.panel, ctx)) && isEnabled(item.q, ctx);
}

/** The context inside one dynamic panel entry: its answers on top of the survey's. */
export function entryContext(ctx: RunContext, entry: Record<string, AnswerValue>): RunContext {
  return { ...ctx, answers: { ...ctx.answers, ...entry } };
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
    ...(init.timeZone ?? survey.settings?.timeZone ? { timeZone: init.timeZone ?? survey.settings?.timeZone } : {}),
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
    get: (kind, id) =>
      kind === "q" ? ctx.answers[id] : kind === "var" ? ctx.variables[id] : kind === "hidden" ? ctx.hidden[id] : ctx.quiz?.[id as keyof QuizResult],
    getAuto: (id) => (id in ctx.answers ? ctx.answers[id] : id in ctx.variables ? ctx.variables[id] : ctx.hidden[id]),
    ...(ctx.now ? { now: ctx.now } : {}),
    ...(ctx.timeZone ? { timeZone: ctx.timeZone } : {}),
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

const PIPE_RE = /\{\{\s*(q|var|hidden|quiz)\.([A-Za-z][A-Za-z0-9_-]*)\s*\}\}/g;

/** Every piping reference in a string, e.g. [{ kind: "q", id: "name" }]. */
export function pipingRefs(s: string): { kind: "q" | "var" | "hidden" | "quiz"; id: string }[] {
  return [...s.matchAll(PIPE_RE)].map((m) => ({ kind: m[1] as "q" | "var" | "hidden" | "quiz", id: m[2]! }));
}

/** Human-readable form of an answer (option labels instead of ids). */
export function displayAnswer(survey: Survey, q: Question, value: AnswerValue | undefined, lang: string): string {
  if (value === undefined) return "";
  const fb = defaultLanguage(survey);
  if ("options" in q) {
    const options = choiceOptions(survey, q);
    const label = (id: AnswerValue) => text(options.find((o) => o.id === id)?.label ?? String(id), lang, fb);
    if (Array.isArray(value)) return value.map(label).join(", ");
    if (typeof value === "string") return label(value);
  }
  if (q.type === "boolean" && typeof value === "boolean") return value ? text(q.trueLabel, lang, fb) || "Yes" : text(q.falseLabel, lang, fb) || "No";
  // Matrix: "Row: column label; ...". Multiple text: "Item: value; ...".
  if (q.type === "matrix" && value && typeof value === "object" && !Array.isArray(value)) {
    const col = (id: AnswerValue) => text(q.columns.find((c) => c.id === id)?.label ?? String(id), lang, fb);
    return q.rows
      .filter((r) => value[r.id] !== undefined)
      .map((r) => `${text(r.label, lang, fb)}: ${Array.isArray(value[r.id]) ? (value[r.id] as AnswerValue[]).map(col).join(", ") : col(value[r.id]!)}`)
      .join("; ");
  }
  if (q.type === "multiple_text" && value && typeof value === "object" && !Array.isArray(value)) {
    return q.items
      .filter((i) => value[i.id] !== undefined)
      .map((i) => `${text(i.label, lang, fb)}: ${String(value[i.id])}`)
      .join("; ");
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
    if (kind === "quiz") return String(ctx.quiz?.[id as keyof QuizResult] ?? "");
    return ctx.hidden[id] ?? "";
  });
}

/**
 * A text shown outside one response (results, dashboards, PDFs): there is no
 * single answer to pipe in, so each {{kind.id}} token becomes [id].
 */
export function staticText(s: string): string {
  return s.replace(PIPE_RE, (_, _kind: string, id: string) => `[${id}]`);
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
  if (!isInput(q) || !isEnabled(q, ctx)) return false;
  return q.required === true || (q.requiredIf !== undefined && evaluate(q.requiredIf, ctx));
}

export type ChoiceQuestion = Extract<Question, { options: Option[] }>;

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
  // With a context: only the options this respondent can pick (visible and enabled).
  return ctx ? all.filter((o) => isVisible(o, ctx) && ("enableIf" in o && o.enableIf !== undefined ? evaluate(o.enableIf, ctx) : true)) : all;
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
  const required = ctx ? isRequired(q, ctx) : isInput(q) && q.required === true;
  const msg = checkShape(q, value, otherText, options, required);
  if (msg !== null || isEmpty(value)) return msg;
  if (q.type === "dynamic_panel") {
    const entries = value as Record<string, AnswerValue>[];
    for (let i = 0; i < entries.length; i++) {
      const sub = ctx ? entryContext(ctx, entries[i]!) : undefined;
      for (const t of q.template as Question[]) {
        if (sub && (!isVisible(t, sub) || !isEnabled(t, sub))) continue;
        const m = validateAnswer(t, entries[i]![t.id], undefined, sub, survey);
        if (m) return `Entry ${i + 1}, ${text("title" in t ? t.title : t.id, ctx?.language ?? "en")}: ${m}`;
      }
    }
  }
  if (ctx === undefined || !("validators" in q)) return msg;
  for (const v of q.validators ?? []) {
    if (!truthy(evalExpr(v.expr, exprScope(ctx)))) return text(v.message, ctx.language) || "Invalid answer";
  }
  return null;
}

const isRecord = (v: unknown): v is Record<string, AnswerValue> => typeof v === "object" && v !== null && !Array.isArray(v);

type TextInput = "text" | "email" | "number" | "phone" | "url";
type TextRules = { minLength?: number | undefined; maxLength?: number | undefined; pattern?: string | undefined; min?: number | undefined; max?: number | undefined };

function checkText(value: AnswerValue, inputType: TextInput | undefined, v?: TextRules): string | null {
  if (inputType === "number") {
    const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
    if (Number.isNaN(n)) return "Expected a number";
    if (v?.min !== undefined && n < v.min) return `Minimum ${v.min}`;
    if (v?.max !== undefined && n > v.max) return `Maximum ${v.max}`;
    return null;
  }
  if (typeof value !== "string") return "Expected text";
  if (v?.minLength !== undefined && value.length < v.minLength) return `At least ${v.minLength} characters`;
  if (v?.maxLength !== undefined && value.length > v.maxLength) return `At most ${v.maxLength} characters`;
  if (v?.pattern !== undefined && !new RegExp(v.pattern).test(value)) return "Invalid format";
  if (inputType === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return "Invalid email";
  if (inputType === "url" && !/^https?:\/\/\S+$/.test(value)) return "Invalid URL";
  if (inputType === "phone" && !/^\+?[0-9 ()-]{6,20}$/.test(value)) return "Invalid phone number";
  return null;
}

function checkMulti(value: AnswerValue, ok: (id: unknown) => boolean, options: Option[], min?: number, max?: number): string | null {
  if (!Array.isArray(value) || !value.every(ok)) return "Expected a list of option ids";
  if (new Set(value).size !== value.length) return "Duplicate options";
  if (min !== undefined && value.length < min) return `Choose at least ${min}`;
  if (max !== undefined && value.length > max) return `Choose at most ${max}`;
  const exclusive = options.filter((o) => o.exclusive).map((o) => o.id);
  if (value.length > 1 && value.some((v) => exclusive.includes(v as string))) return "An exclusive option cannot be combined";
  return null;
}

type CellColumn = Extract<Question, { type: "matrix_dropdown" }>["columns"][number];

function checkCell(col: CellColumn, value: AnswerValue | undefined, shared: { id: string }[] | undefined): string | null {
  if (isEmpty(value)) return col.required ? "required" : null;
  const ids = new Set((col.options ?? shared ?? []).map((o) => o.id));
  switch (col.cellType) {
    case "dropdown":
    case "single_choice":
      return typeof value === "string" && ids.has(value) ? null : "unknown option";
    case "multiple_choice":
      return Array.isArray(value) && value.every((v) => typeof v === "string" && ids.has(v)) && new Set(value).size === value.length ? null : "expected option ids";
    case "number":
      return checkText(value!, "number", { min: col.min, max: col.max });
    case "text":
      return typeof value === "string" ? null : "expected text";
    case "boolean":
      return typeof value === "boolean" ? null : "expected true or false";
    case "rating":
      return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= (col.max ?? 5) ? null : `expected 1 to ${col.max ?? 5}`;
  }
}

function checkCells(q: Extract<Question, { type: "matrix_dropdown" | "matrix_dynamic" }>, row: AnswerValue | undefined, where: string): string | null {
  const cells = row ?? {};
  if (!isRecord(cells)) return `${where}: expected { columnId: value }`;
  const known = new Set(q.columns.map((c) => c.id));
  const extra = Object.keys(cells).find((k) => !known.has(k));
  if (extra) return `${where}: unknown column ${extra}`;
  for (const col of q.columns) {
    const msg = checkCell(col, cells[col.id], q.cellOptions);
    if (msg) return `${where}, ${text(col.label, "en")}: ${msg}`;
  }
  return null;
}

function checkShape(q: Question, value: AnswerValue | undefined, otherText: string | undefined, options: Option[], required: boolean): string | null {
  if (q.type === "statement" || q.type === "image" || q.type === "panel") return value === undefined ? null : "This item takes no answer";
  // Computed by the engine; whatever the client sent is replaced.
  if (q.type === "expression") return null;
  if (isEmpty(value)) return required ? "This question is required" : null;
  const v = value!;

  const optionIds = new Set(options.map((o) => o.id));
  const allowOther = "allowOther" in q && q.allowOther === true;
  const okOption = (id: unknown) => typeof id === "string" && (optionIds.has(id) || (allowOther && id === OTHER_OPTION_ID));

  switch (q.type) {
    case "single_choice":
    case "dropdown":
      if (!okOption(v)) return "Unknown option";
      if (v === OTHER_OPTION_ID && isEmpty(otherText) && required) return "Please describe 'Other'";
      return null;
    case "multiple_choice":
    case "tagbox":
      return checkMulti(v, okOption, options, q.minSelect, q.maxSelect);
    case "image_picker":
      if (q.multiple) return checkMulti(v, okOption, options, q.minSelect, q.maxSelect);
      return okOption(v) ? null : "Unknown option";
    case "ranking": {
      if (!Array.isArray(v) || !v.every(okOption)) return "Expected option ids in rank order";
      if (new Set(v).size !== v.length) return "Each option can be ranked once";
      const lim = rankingLimits(q, options.length);
      if (v.length < lim.min || v.length > lim.max) return rankingMessage(lim);
      return null;
    }
    case "rating":
    case "nps":
    case "csat":
    case "ces": {
      const [min, max] = scaleRange(q)!;
      if (typeof v !== "number" || !Number.isInteger(v)) return "Expected a whole number";
      if (v < min || v > max) return `Expected ${min} to ${max}`;
      return null;
    }
    case "slider": {
      const [min, max, step] = [q.min ?? 0, q.max ?? 100, q.step ?? 1];
      const vals = q.range ? v : [v];
      if (!Array.isArray(vals) || vals.length !== (q.range ? 2 : 1) || !vals.every((x) => typeof x === "number")) return q.range ? "Expected [low, high]" : "Expected a number";
      const nums = vals as number[];
      if (nums.some((x) => x < min || x > max)) return `Expected ${min} to ${max}`;
      if (nums.some((x) => Math.abs((x - min) / step - Math.round((x - min) / step)) > 1e-9)) return `Use steps of ${step}`;
      if (q.range && nums[0]! > nums[1]!) return "Low must not be above high";
      return null;
    }
    case "matrix": {
      if (!isRecord(v)) return "Expected { rowId: columnId }";
      const rows = new Set(q.rows.map((r) => r.id));
      const cols = new Set(q.columns.map((c) => c.id));
      for (const [row, col] of Object.entries(v)) {
        if (!rows.has(row)) return `Unknown row ${row}`;
        const picked = Array.isArray(col) ? col : [col];
        if (!q.multiple && Array.isArray(col)) return "One column per row";
        if (!picked.every((c) => typeof c === "string" && cols.has(c))) return `Unknown column in row ${row}`;
      }
      if (required && q.requireAllRows !== false && Object.keys(v).length < rows.size) return "Answer every row";
      return null;
    }
    case "matrix_dropdown": {
      if (!isRecord(v)) return "Expected { rowId: { columnId: value } }";
      const extra = Object.keys(v).find((r) => !q.rows.some((x) => x.id === r));
      if (extra) return `Unknown row ${extra}`;
      for (const row of q.rows) {
        const msg = checkCells(q, v[row.id], `Row ${text(row.label, "en")}`);
        if (msg) return msg;
      }
      return null;
    }
    case "matrix_dynamic": {
      if (!Array.isArray(v)) return "Expected a list of rows";
      if (q.minRows !== undefined && v.length < q.minRows) return `Add at least ${q.minRows} rows`;
      if (v.length > (q.maxRows ?? 10)) return `At most ${q.maxRows ?? 10} rows`;
      for (let i = 0; i < v.length; i++) {
        const msg = checkCells(q, v[i], `Row ${i + 1}`);
        if (msg) return msg;
      }
      return null;
    }
    case "multiple_text": {
      if (!isRecord(v)) return "Expected { itemId: value }";
      const extra = Object.keys(v).find((k) => !q.items.some((i) => i.id === k));
      if (extra) return `Unknown item ${extra}`;
      for (const item of q.items) {
        const x = v[item.id];
        if (isEmpty(x)) {
          if (item.required) return `${text(item.label, "en")}: required`;
          continue;
        }
        const msg = checkText(x!, item.inputType);
        if (msg) return `${text(item.label, "en")}: ${msg}`;
      }
      return null;
    }
    case "open_text":
      return checkText(v, q.inputType, q.validation);
    case "date": {
      if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return "Expected YYYY-MM-DD";
      if (q.minDate && v < q.minDate) return `On or after ${q.minDate}`;
      if (q.maxDate && v > q.maxDate) return `On or before ${q.maxDate}`;
      return null;
    }
    case "file_upload": {
      if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) return "Expected file ids";
      if (v.length > (q.maxFiles ?? 1)) return `At most ${q.maxFiles ?? 1} files`;
      return null;
    }
    case "signature":
      if (typeof v !== "string") return "Expected a PNG data URL or a file id";
      if (v.startsWith("data:") && !v.startsWith("data:image/")) return "Expected an image";
      if (v.length > 1_500_000) return "Signature image too large";
      return null;
    case "boolean":
      return typeof v === "boolean" ? null : "Expected true or false";
    case "dynamic_panel": {
      if (!Array.isArray(v) || !v.every(isRecord)) return "Expected a list of entries";
      if (q.minPanels !== undefined && v.length < q.minPanels) return `Add at least ${q.minPanels} entries`;
      if (v.length > (q.maxPanels ?? 10)) return `At most ${q.maxPanels ?? 10} entries`;
      for (let i = 0; i < v.length; i++) {
        const extra = Object.keys(v[i] as object).find((k) => !q.template.some((t) => t.id === k));
        if (extra) return `Entry ${i + 1}: unknown question ${extra}`;
      }
      return null;
    }
  }
}

// ---------------------------------------------------------------------------
// Randomisation (the runner shows this order; the server replays it with the same seed)
// ---------------------------------------------------------------------------

/** Pages in the order this respondent sees them: neighbouring pages that share a randomGroup are shuffled. */
export function pageOrder(survey: Survey, seed?: string): Page[] {
  if (!seed) return survey.pages;
  const out: Page[] = [];
  for (let i = 0; i < survey.pages.length; ) {
    const group = survey.pages[i]!.randomGroup;
    let j = i + 1;
    while (group && j < survey.pages.length && survey.pages[j]!.randomGroup === group) j++;
    out.push(...(group ? shuffle(survey.pages.slice(i, j), `${seed}:${group}`) : [survey.pages[i]!]));
    i = j;
  }
  return out;
}

/** A page's questions in display order (randomizeQuestions). */
export function questionOrder(page: Page, seed?: string): Question[] {
  return page.randomizeQuestions && seed ? shuffle(page.questions, `${seed}:${page.id}`) : page.questions;
}

/** Options in display order: randomize shuffles all but the fixed ones. */
export function optionOrder<T extends { fixed?: boolean | undefined }>(q: { id: string; randomize?: boolean | undefined }, options: T[], seed?: string): T[] {
  return q.randomize && seed ? shuffle(options, `${seed}:${q.id}`, (o) => o.fixed === true) : options;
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
      } else if (action.type === "setAnswer") {
        const v = action.expr !== undefined ? computed(evalExpr(action.expr, exprScope(ctx))) : action.value;
        if (v !== undefined) (ctx.prefill ??= {})[action.question] = v;
      } else if (target === null && action.type === "jumpTo") {
        const to = survey.pages.findIndex((p) => p.id === action.page);
        // Pages of a random group are neighbours in any order: a jump into the group starts at its first page.
        const group = survey.pages[to]?.randomGroup;
        target = visibleFrom(survey, group ? survey.pages.findIndex((p) => p.randomGroup === group) : to, ctx);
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
/** With timedOut, unanswered questions are let through (the time ran out); given answers are still checked. */
export function validatePage(page: Page, ctx: RunContext, otherText: Record<string, string> = {}, survey?: Survey, timedOut = false): PageIssue[] {
  const issues: PageIssue[] = [];
  for (const item of pageItems(page)) {
    const q = item.q;
    if (!itemVisible(item, ctx) || !itemEnabled(item, ctx)) continue;
    if (timedOut && isEmpty(ctx.answers[q.id])) continue;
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
  /** Quiz score over the questions this respondent saw (when the survey has correct answers). */
  quiz?: QuizResult;
  /** Set when a time limit ran out (survey limit: the run completed there). */
  timedOut?: "page" | "survey";
  /** Questions the respondent saw and left unanswered (exports tell "seen, nothing selected" from "never shown"). */
  skipped: string[];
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
  /** Randomisation seed the respondent's runner used (page groups). */
  seed?: string;
  /** Seconds spent per page id, for time limits. */
  timings?: Record<string, number>;
}

/**
 * Take the answers of one visited page into the run, in question order, so
 * display conditions on the same page see the answers above them. Answers to
 * hidden questions (and to pages never visited) are never taken: they can't
 * influence logic, quotas or calculations.
 */
function computed(v: unknown): AnswerValue | undefined {
  if (isEmpty(v)) return undefined;
  return typeof v === "number" ? Math.round(v * 1e9) / 1e9 : (v as AnswerValue);
}

/**
 * The value the engine accepts for one question: a disabled question is
 * read-only (its default stands, whatever was sent) and expression blocks
 * are computed here, never taken from the client.
 */
function acceptedValue(q: AnswerableQuestion, given: AnswerValue | undefined, enabled: boolean, ctx: RunContext): AnswerValue | undefined {
  if (q.type === "expression") return computed(evalExpr(q.expression, exprScope(ctx)));
  if (!enabled) return "defaultValue" in q ? q.defaultValue : undefined;
  if (q.type === "dynamic_panel" && Array.isArray(given)) return given.map((e) => (isRecord(e) ? absorbEntry(q, e, ctx) : e));
  return given;
}

/** Same rules inside one dynamic panel entry; unknown keys are kept so validation reports them. */
function absorbEntry(q: DynamicPanel, entry: Record<string, AnswerValue>, ctx: RunContext): Record<string, AnswerValue> {
  const sub = entryContext(ctx, {});
  const out: Record<string, AnswerValue> = {};
  for (const t of q.template as Question[]) {
    if (!isAnswerable(t) || !isVisible(t, sub)) continue;
    const v = acceptedValue(t, entry[t.id], isEnabled(t, sub), sub);
    if (v === undefined) continue;
    out[t.id] = v;
    sub.answers[t.id] = v;
  }
  for (const k of Object.keys(entry)) if (!q.template.some((t) => t.id === k)) out[k] = entry[k]!;
  return out;
}

/** Returns the ids whose sent answer was replaced (read-only defaults, computed values). seen collects the visible questions. */
function absorbPage(survey: Survey, page: Page, given: Answers, ctx: RunContext, seen: Question[] = []): string[] {
  const replaced: string[] = [];
  for (const item of pageItems(page)) {
    const q = item.q;
    if (!isAnswerable(q) || !itemVisible(item, ctx)) continue;
    seen.push(q);
    const enabled = itemEnabled(item, ctx);
    const value = acceptedValue(q, given[q.id] ?? ctx.prefill?.[q.id], enabled, ctx);
    // Dynamic panel entries are cleaned, not replaced, while the panel is enabled.
    if (q.id in given && (q.type === "dynamic_panel" ? !enabled : value !== given[q.id])) replaced.push(q.id);
    if (value === undefined) continue;
    ctx.answers[q.id] = value;
    refreshCalculated(survey, ctx);
  }
  return replaced;
}

/**
 * Replay a whole response through the survey: which pages were seen, which
 * ending was reached, the final variables, and every validation issue.
 * The server uses this to accept a submitted response; the MCP preview tool
 * uses it to let an agent test its branching.
 * With finished=false it stops quietly at the first page whose required
 * answers are missing (a partial response).
 */
export function run(declared: Survey, input: RunInput, finished = true): RunResult {
  // Navigation follows the respondent's page order; it only differs inside random groups.
  const survey = input.seed ? { ...declared, pages: pageOrder(declared, input.seed) } : declared;
  const ctx = newContext(survey, { ...input, answers: {} });
  const path: string[] = [];
  const replaced = new Set<string>();
  const issues: PageIssue[] = [];
  const seen: Question[] = [];
  const passPercent = survey.settings?.quiz?.passPercent;
  const surveyLimit = survey.settings?.timeLimitSeconds;
  let spent = 0;
  let timedOut: RunResult["timedOut"];
  const done = (ending: string | null, ok: boolean, quotaFull?: string): RunResult => ({
    path,
    ending,
    finished: ok,
    variables: ctx.variables,
    issues,
    answers: ctx.answers,
    unreachable: Object.keys(input.answers).filter((id) => !(id in ctx.answers) || replaced.has(id)),
    quotas: ok && quotaFull === undefined ? matchingQuotas(survey, ctx) : [],
    ...(quotaFull !== undefined ? { quotaFull } : {}),
    ...(ctx.quiz ? { quiz: ctx.quiz } : {}),
    ...(timedOut ? { timedOut } : {}),
    skipped: [...new Set(seen.filter((q) => !(q.id in ctx.answers)).map((q) => q.id))],
  });
  let step = firstStep(survey, ctx);
  let guard = 0;
  while (step.kind === "page" && guard++ <= survey.pages.length) {
    const pageId = step.pageId;
    const page = survey.pages.find((p) => p.id === pageId)!;
    path.push(page.id);
    for (const id of absorbPage(survey, page, input.answers, ctx, seen)) replaced.add(id);
    ctx.quiz = scoreQuiz(seen, ctx.answers, passPercent);
    spent += input.timings?.[page.id] ?? 0;
    const pageOut = page.timeLimitSeconds !== undefined && (input.timings?.[page.id] ?? 0) >= page.timeLimitSeconds;
    const surveyOut = surveyLimit !== undefined && spent >= surveyLimit;
    if (pageOut || surveyOut) timedOut = surveyOut ? "survey" : "page";
    const pageIssues = validatePage(page, ctx, input.otherText, survey, pageOut || surveyOut);
    if (pageIssues.length) {
      if (finished) issues.push(...pageIssues);
      return done(null, false);
    }
    if (input.quotaCounts) {
      const full = fullQuota(survey, ctx, input.quotaCounts, page.id);
      if (full) return done(full.ending, true, full.quota);
    }
    // The survey's time is up: it completes here, as the runner did.
    if (surveyOut) return done(defaultEnding(survey), true);
    step = nextStep(survey, page.id, ctx);
  }
  if (input.quotaCounts) {
    const full = fullQuota(survey, ctx, input.quotaCounts);
    if (full) return done(full.ending, true, full.quota);
  }
  return done(step.kind === "end" ? step.endingId : null, true);
}

/** Where a respondent stands after submitting some pages: what a page-by-page runner shows next. */
export interface RunnerState {
  /** The page to show now; null when the run has ended. */
  pageId: string | null;
  /** Pages submitted so far, in order (the current page is not included). */
  path: string[];
  /** The ending reached (pageId null). */
  ending: string | null;
  /** Problems on the current page, when it was submitted and refused. */
  issues: PageIssue[];
  /** Answers, variables and quiz score accepted so far, including the current page (for conditions and piping on it). */
  ctx: RunContext;
  quotaFull?: string;
}

/**
 * Replay the first `submitted` pages a respondent passed and return the page
 * to show next, using the same rules as run(): page logic, display
 * conditions, required answers, quotas and endings. The web preview calls it
 * after every Next / Back.
 */
export function runnerState(declared: Survey, input: RunInput, submitted: number): RunnerState {
  const survey = input.seed ? { ...declared, pages: pageOrder(declared, input.seed) } : declared;
  const ctx = newContext(survey, { ...input, answers: {} });
  const path: string[] = [];
  const seen: Question[] = [];
  const passPercent = survey.settings?.quiz?.passPercent;
  let step = firstStep(survey, ctx);
  let guard = 0;
  while (step.kind === "page" && guard++ <= survey.pages.length) {
    const pageId = step.pageId;
    const page = survey.pages.find((p) => p.id === pageId)!;
    absorbPage(survey, page, input.answers, ctx, seen);
    ctx.quiz = scoreQuiz(seen, ctx.answers, passPercent);
    if (path.length >= submitted) return { pageId, path, ending: null, issues: [], ctx };
    const issues = validatePage(page, ctx, input.otherText, survey);
    if (issues.length) return { pageId, path, ending: null, issues, ctx };
    path.push(pageId);
    if (input.quotaCounts) {
      const full = fullQuota(survey, ctx, input.quotaCounts, pageId);
      if (full) return { pageId: null, path, ending: full.ending, issues: [], ctx, quotaFull: full.quota };
    }
    step = nextStep(survey, pageId, ctx);
  }
  if (input.quotaCounts) {
    const full = fullQuota(survey, ctx, input.quotaCounts);
    if (full) return { pageId: null, path, ending: full.ending, issues: [], ctx, quotaFull: full.quota };
  }
  return { pageId: null, path, ending: step.kind === "end" ? step.endingId : null, issues: [], ctx };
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
