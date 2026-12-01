/**
 * Import a SurveyJS survey JSON (their public data format) into a Wexmira
 * survey. Written from the published format description only (see
 * docs/CLEAN-ROOM.md): this reads files people already have; it shares no
 * code with SurveyJS.
 *
 * What maps: pages, panels, dynamic panels, every common question type,
 * choices (values become option ids, numbers keep their export codes),
 * visibleIf / enableIf / requiredIf (simple ones become JSON conditions,
 * the rest expressions), validators, calculated values, complete and skip
 * triggers, completedHtml(OnCondition), time limits, random order, quiz
 * answers, localised texts. Anything that can't be mapped is listed in
 * warnings instead of being dropped silently.
 */
import { FUNCTIONS, printExpr, type Expr } from "./expression.js";
import { RedirectUrl, SCHEMA_VERSION, type Condition, type Ending, type LogicRule, type Page, type Question, type Survey } from "./survey.js";

type LocalizedText = string | Record<string, string>;
// SurveyJS JSON is untyped input: read it defensively.
type J = Record<string, any>;

export interface ImportResult {
  survey: Survey;
  warnings: string[];
}

const CHOICE_TYPES = new Set(["radiogroup", "checkbox", "dropdown", "tagbox", "ranking", "imagepicker"]);

// ---------------------------------------------------------------------------
// SurveyJS expression syntax -> our expression tree
// ---------------------------------------------------------------------------

type Tok = { k: "num" | "str" | "ref" | "word" | "op" | "end"; v: string };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
    } else if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^[0-9]*\.?[0-9]+(?:[eE][-+]?[0-9]+)?/.exec(src.slice(i))!;
      out.push({ k: "num", v: m[0] });
      i += m[0].length;
    } else if (c === "'" || c === '"') {
      let s = "";
      i++;
      while (i < src.length && src[i] !== c) {
        if (src[i] === "\\") i++;
        s += src[i++] ?? "";
      }
      i++;
      out.push({ k: "str", v: s });
    } else if (c === "{") {
      const end = src.indexOf("}", i);
      if (end < 0) throw new Error("unclosed {");
      out.push({ k: "ref", v: src.slice(i + 1, end).trim() });
      i = end + 1;
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ k: "word", v: m[0] });
      i += m[0].length;
    } else {
      const op = ["<=", ">=", "==", "!=", "<>", "&&", "||", "=", "<", ">", "+", "-", "*", "/", "%", "!", "(", ")", "[", "]", ","].find((o) => src.startsWith(o, i));
      if (!op) throw new Error(`unexpected '${c}'`);
      out.push({ k: "op", v: op });
      i += op.length;
    }
  }
  out.push({ k: "end", v: "" });
  return out;
}

const FN_ALIASES: Record<string, string> = { currentdate: "today", getdate: "", iif: "iif" };

/** Parse SurveyJS's expression syntax. resolveRef maps a {name} to our reference node. */
function parseSurveyJs(src: string, resolveRef: (name: string) => Expr): Expr {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p]!;
  const word = (...ws: string[]) => peek().k === "word" && ws.includes(peek().v.toLowerCase());
  const op = (...os: string[]) => peek().k === "op" && os.includes(peek().v);
  const call = (fn: string, ...args: Expr[]): Expr => ({ t: "call", fn, args });
  const not = (a: Expr): Expr => ({ t: "un", op: "not", a });

  const or = (): Expr => {
    let a = and();
    while (word("or") || op("||")) {
      p++;
      a = { t: "bin", op: "or", a, b: and() };
    }
    return a;
  };
  const and = (): Expr => {
    let a = unaryNot();
    while (word("and") || op("&&")) {
      p++;
      a = { t: "bin", op: "and", a, b: unaryNot() };
    }
    return a;
  };
  const unaryNot = (): Expr => {
    if (word("not") || op("!")) {
      p++;
      return not(unaryNot());
    }
    return cmp();
  };
  const cmp = (): Expr => {
    const a = add();
    if (word("empty")) return p++, call("isEmpty", a);
    if (word("notempty")) return p++, call("notEmpty", a);
    if (word("contains")) return p++, call("contains", a, add());
    if (word("notcontains")) return p++, not(call("contains", a, add()));
    if (word("anyof")) return p++, call("containsAny", a, add());
    if (word("allof")) return p++, call("containsAll", a, add());
    if (word("noneof")) return p++, not(call("containsAny", a, add()));
    if (op("=", "==", "!=", "<>", "<", "<=", ">", ">=")) {
      const raw = toks[p++]!.v;
      const o = raw === "=" ? "==" : raw === "<>" ? "!=" : raw;
      return { t: "bin", op: o, a, b: add() };
    }
    return a;
  };
  const add = (): Expr => {
    let a = mul();
    while (op("+", "-")) {
      const o = toks[p++]!.v;
      a = { t: "bin", op: o, a, b: mul() };
    }
    return a;
  };
  const mul = (): Expr => {
    let a = unary();
    while (op("*", "/", "%")) {
      const o = toks[p++]!.v;
      a = { t: "bin", op: o, a, b: unary() };
    }
    return a;
  };
  const unary = (): Expr => {
    if (op("-")) {
      p++;
      return { t: "un", op: "-", a: unary() };
    }
    return primary();
  };
  const list = (close: string): Expr[] => {
    const items: Expr[] = [];
    if (!op(close)) {
      do items.push(or());
      while (op(",") && ++p);
    }
    if (!op(close)) throw new Error(`expected '${close}'`);
    p++;
    return items;
  };
  const primary = (): Expr => {
    const t = toks[p++]!;
    if (t.k === "num") return { t: "lit", v: Number(t.v) };
    if (t.k === "str") return { t: "lit", v: t.v };
    if (t.k === "ref") return resolveRef(t.v);
    if (t.k === "op" && t.v === "(") {
      const e = or();
      if (!op(")")) throw new Error("expected ')'");
      p++;
      return e;
    }
    if (t.k === "op" && t.v === "[") return { t: "arr", items: list("]") };
    if (t.k === "word") {
      const low = t.v.toLowerCase();
      if (low === "true" || low === "false") return { t: "lit", v: low === "true" };
      if (low === "null" || low === "undefined") return { t: "lit", v: null };
      if (op("(")) {
        p++;
        const args = list(")");
        const alias = FN_ALIASES[low];
        if (alias === "") return args[0] ?? { t: "lit", v: null };
        const fn = alias ?? Object.keys(FUNCTIONS).find((f) => f.toLowerCase() === low);
        if (!fn) throw new Error(`function ${t.v}() has no Wexmira equivalent`);
        return call(fn, ...args);
      }
      throw new Error(`unknown word '${t.v}'`);
    }
    throw new Error("unexpected end of expression");
  };
  const e = or();
  if (peek().k !== "end") throw new Error(`unexpected '${peek().v}'`);
  return e;
}

/** Simple comparisons become JSON conditions (easier to read and edit); the rest stay expressions. */
function toCondition(e: Expr): Condition {
  const json = (x: Expr): Condition | null => {
    if (x.t === "bin" && (x.op === "and" || x.op === "or")) {
      const a = json(x.a);
      const b = json(x.b);
      if (!a || !b) return null;
      const key = x.op === "and" ? "all" : "any";
      const flat = (c: Condition) => (key in c ? (c as Record<string, Condition[]>)[key]! : [c]);
      return { [key]: [...flat(a), ...flat(b)] } as Condition;
    }
    if (x.t === "un" && x.op === "not") {
      const a = json(x.a);
      return a ? { not: a } : null;
    }
    const leaf = (ref: Expr, op: Condition extends never ? never : string, value?: unknown): Condition | null => {
      if (ref.t !== "ref" || ref.path.length || (ref.kind !== "q" && ref.kind !== "var")) return null;
      const base = ref.kind === "q" ? { question: ref.id } : { variable: ref.id };
      return { ...base, op, ...(value !== undefined ? { value } : {}) } as Condition;
    };
    const lit = (v: Expr) => (v.t === "lit" && v.v !== null ? v.v : v.t === "arr" && v.items.every((i) => i.t === "lit" && i.v !== null) ? v.items.map((i) => (i as { v: unknown }).v) : undefined);
    if (x.t === "bin") {
      const ops: Record<string, [string, string]> = { "==": ["equals", "equals"], "!=": ["notEquals", "notEquals"], ">": ["gt", "lt"], ">=": ["gte", "lte"], "<": ["lt", "gt"], "<=": ["lte", "gte"] };
      const pair = ops[x.op];
      if (!pair) return null;
      if (lit(x.b) !== undefined && !Array.isArray(lit(x.b))) return leaf(x.a, pair[0], lit(x.b));
      if (lit(x.a) !== undefined && !Array.isArray(lit(x.a))) return leaf(x.b, pair[1], lit(x.a));
      return null;
    }
    if (x.t === "call") {
      const [a, b] = x.args;
      if (x.fn === "isEmpty") return leaf(a!, "notAnswered");
      if (x.fn === "notEmpty") return leaf(a!, "answered");
      const v = b ? lit(b) : undefined;
      if (v === undefined) return null;
      if (x.fn === "contains" && !Array.isArray(v)) return leaf(a!, "contains", v);
      if (x.fn === "containsAny") return leaf(a!, "includesAny", Array.isArray(v) ? v : [v]);
      if (x.fn === "containsAll") return leaf(a!, "includesAll", Array.isArray(v) ? v : [v]);
    }
    return null;
  };
  return json(e) ?? { expr: printExpr(e) };
}

// ---------------------------------------------------------------------------
// Importer
// ---------------------------------------------------------------------------

export function importSurveyJs(input: unknown, opts: { id?: string } = {}): ImportResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a SurveyJS survey JSON object.");
  const src = input as J;
  const warnings: string[] = [];
  const lang = typeof src.locale === "string" && src.locale ? src.locale : "en";
  const languages = new Set<string>([lang]);

  // ---- ids ----------------------------------------------------------------
  const used = new Set<string>();
  const toId = (raw: unknown, prefix: string): string => {
    let id = String(raw ?? "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60);
    if (!/^[A-Za-z]/.test(id)) id = `${prefix}${id}`;
    let out = id;
    for (let n = 2; used.has(out); n++) out = `${id}_${n}`;
    used.add(out);
    return out;
  };
  const optionId = (value: unknown, taken: Set<string>): string => {
    let id = String(value).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60);
    if (!/^[A-Za-z]/.test(id)) id = `o${id}`;
    let out = id;
    for (let n = 2; taken.has(out); n++) out = `${id}_${n}`;
    taken.add(out);
    return out;
  };

  const text = (v: unknown): LocalizedText | undefined => {
    if (typeof v === "string") return pipeRefs(v);
    if (v && typeof v === "object") {
      const out: Record<string, string> = {};
      for (const [k, s] of Object.entries(v as J)) {
        if (typeof s !== "string") continue;
        const code = k === "default" ? lang : k;
        languages.add(code);
        out[code] = pipeRefs(s);
      }
      return Object.keys(out).length === 1 && out[lang] !== undefined ? out[lang] : Object.keys(out).length ? out : undefined;
    }
    return undefined;
  };
  const plain = (v: LocalizedText | undefined): LocalizedText | undefined => {
    const strip = (s: string) => s.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|h\d|li)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\n{3,}/g, "\n\n").trim();
    if (v === undefined) return undefined;
    return typeof v === "string" ? strip(v) : Object.fromEntries(Object.entries(v).map(([k, s]) => [k, strip(s)]));
  };

  // ---- pass 1: every element's id and choice values ------------------------
  type Info = { id: string; type: string; choices?: Map<string, string>; dp?: string };
  const byName = new Map<string, Info>();
  const pagesIn: J[] = Array.isArray(src.pages) && src.pages.length ? src.pages : [{ name: "page1", elements: src.elements ?? src.questions ?? [] }];
  const elementsOf = (c: J): J[] => (Array.isArray(c.elements) ? c.elements : Array.isArray(c.questions) ? c.questions : Array.isArray(c.templateElements) ? c.templateElements : []);
  const choiceMap = (el: J): Map<string, string> | undefined => {
    if (!CHOICE_TYPES.has(el.type)) return undefined;
    const taken = new Set<string>(["other"]);
    const m = new Map<string, string>();
    for (const c of Array.isArray(el.choices) ? el.choices : []) {
      const value = c && typeof c === "object" ? c.value : c;
      m.set(String(value), optionId(value, taken));
    }
    if (el.showNoneItem || el.hasNone) m.set(String(el.noneValue ?? "none"), optionId("none", taken));
    m.set(String(el.otherValue ?? "other"), "other");
    return m;
  };
  const register = (el: J, dp?: string) => {
    if (!el || typeof el !== "object" || typeof el.type !== "string") return;
    const info: Info = { id: toId(el.name, "q"), type: el.type, ...(dp ? { dp } : {}) };
    const cm = choiceMap(el);
    if (cm) info.choices = cm;
    if (typeof el.name === "string") byName.set(el.name, info);
    for (const child of elementsOf(el)) register(child, el.type === "paneldynamic" ? info.id : dp);
  };
  const pageIds = pagesIn.map((pg, i) => toId(pg.name ?? `page${i + 1}`, "p"));
  pagesIn.forEach((pg) => elementsOf(pg).forEach((el) => register(el)));
  const calcVars = new Map<string, string>();
  for (const cv of Array.isArray(src.calculatedValues) ? src.calculatedValues : []) if (cv?.name) calcVars.set(cv.name, toId(cv.name, "v"));

  // ---- references and conditions -------------------------------------------
  const resolveRef = (raw: string): Expr => {
    const parts = raw.split(".");
    // {panel.x} and {row.x} refer to the current dynamic panel entry / matrix row.
    if ((parts[0] === "panel" || parts[0] === "row") && parts.length > 1) {
      const inner = byName.get(parts.slice(1).join("."));
      if (parts[0] === "row" || !inner) throw new Error(`{${raw}} (row/panel context) has no Wexmira equivalent`);
      return { t: "ref", kind: "q", id: inner.id, path: [] };
    }
    for (let n = parts.length; n > 0; n--) {
      const name = parts.slice(0, n).join(".");
      const path = parts.slice(n);
      if (byName.has(name)) return { t: "ref", kind: "q", id: byName.get(name)!.id, path };
      if (calcVars.has(name)) return { t: "ref", kind: "var", id: calcVars.get(name)!, path };
    }
    throw new Error(`{${raw}} is not a question or calculated value in this survey`);
  };
  const infoById = new Map([...byName.values()].map((i) => [i.id, i]));
  /** Choice questions store option ids; map compared values to them. */
  const mapChoices = (e: Expr): Expr => {
    const mapLit = (ref: Expr, v: Expr): Expr => {
      const choices = ref.t === "ref" && ref.kind === "q" && !ref.path.length ? infoById.get(ref.id)?.choices : undefined;
      if (!choices) return v;
      if (v.t === "lit" && v.v !== null) return { t: "lit", v: choices.get(String(v.v)) ?? v.v };
      if (v.t === "arr") return { t: "arr", items: v.items.map((i) => mapLit(ref, i)) };
      return v;
    };
    switch (e.t) {
      case "bin": {
        const a = mapChoices(e.a);
        const b = mapChoices(e.b);
        if (e.op === "==" || e.op === "!=") return { ...e, a: mapLit(b, a), b: mapLit(a, b) };
        return { ...e, a, b };
      }
      case "un":
        return { ...e, a: mapChoices(e.a) };
      case "arr":
        return { ...e, items: e.items.map(mapChoices) };
      case "call": {
        const args = e.args.map(mapChoices);
        if (["contains", "containsAny", "containsAll"].includes(e.fn) && args.length === 2) args[1] = mapLit(args[0]!, args[1]!);
        return { ...e, args };
      }
      default:
        return e;
    }
  };
  const expr = (s: unknown, where: string): Expr | undefined => {
    if (typeof s !== "string" || !s.trim()) return undefined;
    try {
      return mapChoices(parseSurveyJs(s, resolveRef));
    } catch (err) {
      warnings.push(`${where}: skipped expression "${s}": ${(err as Error).message}.`);
      return undefined;
    }
  };
  const cond = (s: unknown, where: string): Condition | undefined => {
    const e = expr(s, where);
    return e ? toCondition(e) : undefined;
  };
  /** {name} in texts becomes {{q.id}} piping. */
  function pipeRefs(s: string): string {
    return s.replace(/\{([^{}]+)\}/g, (m, name: string) => {
      const info = byName?.get(name.trim());
      if (info) return `{{q.${info.id}}}`;
      const v = calcVars?.get(name.trim());
      return v ? `{{var.${v}}}` : m;
    });
  }

  // ---- pass 2: elements -----------------------------------------------------
  const choiceValue = (info: Info | undefined, v: unknown): unknown => {
    if (!info?.choices) return v;
    if (Array.isArray(v)) return v.map((x) => info.choices!.get(String(x)) ?? x);
    return info.choices.get(String(v)) ?? v;
  };
  const options = (el: J, info: Info, image = false) => {
    const out: J[] = [];
    for (const c of Array.isArray(el.choices) ? el.choices : []) {
      const value = c && typeof c === "object" ? c.value : c;
      const o: J = { id: info.choices!.get(String(value))!, label: text(c?.text) ?? String(value) };
      if (typeof value === "number") o.value = value;
      if (image) o.imageUrl = c?.imageLink ?? c?.imageUrl;
      const vis = cond(c?.visibleIf, `${el.name} choice ${value}`);
      if (vis) o.showIf = vis;
      out.push(o);
    }
    if (el.showNoneItem || el.hasNone) out.push({ id: info.choices!.get(String(el.noneValue ?? "none"))!, label: text(el.noneText) ?? "None", exclusive: true, fixed: true });
    return out;
  };

  const convert = (el: J, where: string): Question[] => {
    if (!el || typeof el !== "object") return [];
    const info = byName.get(el.name);
    if (!info) {
      warnings.push(`${where}: element without a name was skipped.`);
      return [];
    }
    const at = `${where} '${el.name}'`;
    const q: J = { id: info.id };
    const title = text(el.title) ?? text(el.name);
    const common = () => {
      q.title = title;
      if (el.description) q.description = text(el.description);
      if (el.isRequired) q.required = true;
      const r = cond(el.requiredIf, at);
      if (r) q.requiredIf = r;
      const en = cond(el.enableIf, at);
      if (en) q.enableIf = en;
      if (el.readOnly) q.enableIf = { expr: "false" };
      if (el.defaultValue !== undefined) q.defaultValue = choiceValue(info, el.defaultValue);
      if (el.correctAnswer !== undefined) q.correctAnswer = choiceValue(info, el.correctAnswer);
      if (el.showCommentArea || el.hasComment) {
        q.allowComment = true;
        if (el.commentText) q.commentLabel = text(el.commentText);
      }
    };
    const v = cond(el.visibleIf, at);
    if (v) q.showIf = v;
    if (el.visible === false) q.showIf = { expr: "false" };

    const validators = (rules: J[] | undefined) => {
      for (const r of Array.isArray(rules) ? rules : []) {
        if (r.type === "numeric") q.validation = { ...q.validation, ...(r.minValue !== undefined ? { min: r.minValue } : {}), ...(r.maxValue !== undefined ? { max: r.maxValue } : {}) };
        else if (r.type === "text") q.validation = { ...q.validation, ...(r.minLength ? { minLength: r.minLength } : {}), ...(r.maxLength ? { maxLength: r.maxLength } : {}) };
        else if (r.type === "regex" && r.regex) q.validation = { ...q.validation, pattern: r.regex, ...(r.text ? { patternMessage: text(r.text) } : {}) };
        else if (r.type === "email") q.inputType = "email";
        else if (r.type === "answercount") {
          if (r.minCount) q.minSelect = r.minCount;
          if (r.maxCount) q.maxSelect = r.maxCount;
        } else if (r.type === "expression") {
          const e = expr(r.expression, `${at} validator`);
          if (e) (q.validators ??= []).push({ expr: printExpr(e), message: text(r.text) ?? "Invalid answer" });
        } else warnings.push(`${at}: validator '${r.type}' was skipped.`);
      }
    };
    const choiceExtras = () => {
      if (el.showOtherItem || el.hasOther) {
        q.allowOther = true;
        if (el.otherText) q.otherLabel = text(el.otherText);
      }
      if (el.choicesOrder === "random") q.randomize = true;
      if (el.choicesFromQuestion) {
        const from = byName.get(el.choicesFromQuestion);
        if (from) q.optionsFrom = { question: from.id, mode: el.choicesFromQuestionMode === "unselected" ? "unselected" : el.choicesFromQuestionMode === "all" ? "all" : "selected" };
        if (from?.choices) for (const [k, id] of from.choices) info.choices!.set(k, id);
      }
    };
    const cellColumns = (cols: J[]) =>
      (Array.isArray(cols) ? cols : []).map((c) => {
        const cellType = { dropdown: "dropdown", radiogroup: "single_choice", checkbox: "multiple_choice", text: "text", comment: "text", boolean: "boolean", rating: "rating", expression: "text" }[String(c.cellType ?? el.cellType ?? "dropdown")] ?? "text";
        const col: J = { id: optionId(c.name, new Set()), label: text(c.title) ?? String(c.name), cellType };
        if (c.cellType === "text" && c.inputType === "number") col.cellType = "number";
        if (c.isRequired) col.required = true;
        if (Array.isArray(c.choices)) col.options = c.choices.map((x: unknown, i: number) => toCellOption(x, i));
        if (cellType === "rating" && c.rateMax) col.max = Math.min(10, c.rateMax);
        if (c.visibleIf) warnings.push(`${at}: column '${c.name}' visibleIf was skipped (column conditions are not supported).`);
        return col;
      });
    const toCellOption = (x: unknown, _i: number) => {
      const value = x && typeof x === "object" ? (x as J).value : x;
      return { id: optionId(value, new Set()), label: text((x as J)?.text) ?? String(value), ...(typeof value === "number" ? { value } : {}) };
    };

    switch (el.type) {
      case "text": {
        common();
        if (el.inputType === "date") {
          q.type = "date";
          if (el.min) q.minDate = el.min;
          if (el.max) q.maxDate = el.max;
          break;
        }
        q.type = "open_text";
        const it = { email: "email", number: "number", tel: "phone", url: "url" }[String(el.inputType)];
        if (it) q.inputType = it;
        if (el.placeholder) q.placeholder = text(el.placeholder);
        if (el.maxLength) q.validation = { maxLength: el.maxLength };
        if (el.inputType === "number" && (el.min !== undefined || el.max !== undefined)) q.validation = { ...q.validation, ...(el.min !== undefined ? { min: Number(el.min) } : {}), ...(el.max !== undefined ? { max: Number(el.max) } : {}) };
        validators(el.validators);
        break;
      }
      case "comment":
        common();
        q.type = "open_text";
        q.multiline = true;
        if (el.placeholder) q.placeholder = text(el.placeholder);
        if (el.maxLength) q.validation = { maxLength: el.maxLength };
        validators(el.validators);
        break;
      case "radiogroup":
      case "dropdown":
      case "checkbox":
      case "tagbox":
      case "ranking":
      case "imagepicker": {
        common();
        q.type = { radiogroup: "single_choice", dropdown: "dropdown", checkbox: "multiple_choice", tagbox: "tagbox", ranking: "ranking", imagepicker: "image_picker" }[el.type as string];
        choiceExtras();
        q.options = options(el, info, el.type === "imagepicker");
        if (el.type === "imagepicker" && el.multiSelect) q.multiple = true;
        if (el.type === "ranking" || el.type === "imagepicker") delete q.allowOther;
        if (el.type === "checkbox" && (el.showSelectAllItem || el.hasSelectAll)) q.selectAll = true;
        // A single-pick image picker ignores the limits in SurveyJS too (and Wexmira refuses them).
        const limits = el.type !== "ranking" && (el.type !== "imagepicker" || el.multiSelect);
        if (el.maxSelectedChoices && limits) q.maxSelect = el.maxSelectedChoices;
        if (el.minSelectedChoices && limits) q.minSelect = el.minSelectedChoices;
        // Select-to-rank with a limit is a top-N ranking.
        if (el.type === "ranking" && typeof el.maxSelectedChoices === "number" && el.maxSelectedChoices > 0) {
          q.rankMode = "top";
          q.rankTop = el.maxSelectedChoices;
          if (typeof el.minSelectedChoices === "number" && el.minSelectedChoices > 0) q.rankMin = Math.min(el.minSelectedChoices, el.maxSelectedChoices);
        }
        if (el.placeholder && (el.type === "dropdown" || el.type === "tagbox")) q.placeholder = text(el.placeholder);
        validators(el.validators);
        break;
      }
      case "boolean":
        common();
        q.type = "boolean";
        if (el.labelTrue) q.trueLabel = text(el.labelTrue);
        if (el.labelFalse) q.falseLabel = text(el.labelFalse);
        if (q.defaultValue !== undefined) q.defaultValue = q.defaultValue === true || q.defaultValue === "true";
        break;
      case "rating": {
        common();
        const values = Array.isArray(el.rateValues) ? el.rateValues.map((r: unknown) => Number(r && typeof r === "object" ? (r as J).value : r)) : null;
        const min = values ? Math.min(...values) : Number(el.rateMin ?? 1);
        const max = values ? Math.max(...values) : Number(el.rateMax ?? (el.rateCount ? min + el.rateCount - 1 : 5));
        if ((min === 0 || min === 1) && max >= 2 && max <= 10 && (el.rateStep ?? 1) === 1) {
          q.type = "rating";
          if (min !== 1) q.min = min;
          if (max !== 5) q.max = max;
          const style = { stars: "stars", smileys: "smileys" }[String(el.rateType)];
          if (style) q.style = style;
        } else {
          q.type = "slider";
          q.min = min;
          q.max = max;
          if (el.rateStep) q.step = el.rateStep;
          warnings.push(`${at}: rating ${min}..${max} became a slider (ratings go up to 10).`);
        }
        if (el.minRateDescription) q.minLabel = text(el.minRateDescription);
        if (el.maxRateDescription) q.maxLabel = text(el.maxRateDescription);
        break;
      }
      case "matrix":
        common();
        q.type = "matrix";
        q.rows = (el.rows ?? []).map((r: unknown) => ({ id: optionId(r && typeof r === "object" ? (r as J).value : r, new Set()), label: text((r as J)?.text) ?? String(r && typeof r === "object" ? (r as J).value : r) }));
        q.columns = (el.columns ?? []).map((c: unknown, i: number) => toCellOption(c, i));
        if (el.isAllRowRequired) q.requireAllRows = true;
        else if (q.required) q.requireAllRows = false;
        if (el.rowsOrder === "random") q.randomizeRows = true;
        break;
      case "matrixdropdown":
        common();
        q.type = "matrix_dropdown";
        q.rows = (el.rows ?? []).map((r: unknown) => ({ id: optionId(r && typeof r === "object" ? (r as J).value : r, new Set()), label: text((r as J)?.text) ?? String(r && typeof r === "object" ? (r as J).value : r) }));
        q.columns = cellColumns(el.columns);
        if (Array.isArray(el.choices)) q.cellOptions = el.choices.map((x: unknown, i: number) => toCellOption(x, i));
        break;
      case "matrixdynamic":
        common();
        q.type = "matrix_dynamic";
        q.columns = cellColumns(el.columns);
        if (Array.isArray(el.choices)) q.cellOptions = el.choices.map((x: unknown, i: number) => toCellOption(x, i));
        if (el.minRowCount) q.minRows = el.minRowCount;
        if (el.maxRowCount) q.maxRows = Math.min(100, el.maxRowCount);
        if (el.addRowText) q.addRowLabel = text(el.addRowText);
        break;
      case "multipletext":
        common();
        q.type = "multiple_text";
        q.items = (el.items ?? []).map((it: J) => ({
          id: optionId(it.name, new Set()),
          label: text(it.title) ?? String(it.name),
          ...({ email: { inputType: "email" }, number: { inputType: "number" }, tel: { inputType: "phone" }, url: { inputType: "url" } }[String(it.inputType)] ?? {}),
          ...(it.isRequired ? { required: true } : {}),
        }));
        if (el.colCount) q.columns = Math.min(4, el.colCount);
        break;
      case "file":
        common();
        q.type = "file_upload";
        if (el.allowMultiple) q.maxFiles = Math.min(10, el.maxFiles ?? 10);
        if (el.maxSize) q.maxSizeMb = Math.max(0.1, Math.min(100, el.maxSize / 1_048_576));
        if (el.acceptedTypes) q.accept = String(el.acceptedTypes).split(",").map((s) => s.trim());
        break;
      case "signaturepad":
        common();
        q.type = "signature";
        break;
      case "expression": {
        q.type = "expression";
        q.title = title;
        const e = expr(el.expression, at);
        if (!e) return [];
        q.expression = printExpr(e);
        if (el.displayStyle === "currency") {
          q.format = "currency";
          if (el.currency) q.currency = el.currency;
        } else if (el.displayStyle === "percent") q.format = "percent";
        if (el.maximumFractionDigits !== undefined) q.decimals = el.maximumFractionDigits;
        break;
      }
      case "html":
        q.type = "statement";
        q.title = plain(text(el.html)) || title;
        break;
      case "image":
        q.type = "image";
        q.imageUrl = el.imageLink;
        q.alt = text(el.altText) ?? text(el.title) ?? text(el.name);
        if (typeof el.imageWidth === "number" || /^\d+$/.test(String(el.imageWidth ?? ""))) q.width = Number(el.imageWidth);
        break;
      case "slider":
        common();
        q.type = "slider";
        if (el.min !== undefined) q.min = el.min;
        if (el.max !== undefined) q.max = el.max;
        if (el.step) q.step = el.step;
        if (el.sliderType === "range") q.range = true;
        break;
      case "panel": {
        q.type = "panel";
        if (el.title) q.title = title;
        if (el.description) q.description = text(el.description);
        const en = cond(el.enableIf, at);
        if (en) q.enableIf = en;
        if (el.state === "collapsed") q.collapsed = true;
        const inner: Question[] = [];
        for (const child of elementsOf(el)) {
          for (const cq of convert(child, `${at} >`)) {
            if (cq.type === "panel") {
              warnings.push(`${at}: nested panel '${cq.id}' was opened up (panels don't nest).`);
              inner.push(...(cq.questions as Question[]).map((x) => (cq.showIf && !x.showIf ? ({ ...x, showIf: cq.showIf } as Question) : x)));
            } else if (cq.type === "dynamic_panel") {
              warnings.push(`${at}: dynamic panel '${cq.id}' was moved out of its panel.`);
              return [q as Question, cq];
            } else inner.push(cq);
          }
        }
        if (!inner.length) return [];
        q.questions = inner;
        break;
      }
      case "paneldynamic": {
        common();
        q.type = "dynamic_panel";
        const tpl = elementsOf(el).flatMap((child) => convert(child, `${at} >`)).flatMap((cq) => (cq.type === "panel" ? (cq.questions as Question[]) : cq.type === "dynamic_panel" ? [] : [cq]));
        if (!tpl.length) return [];
        q.template = tpl.map((t) => {
          const { allowOther: _o, otherLabel: _l, allowComment: _c, commentLabel: _cl, ...rest } = t as J;
          if (_o || _c) warnings.push(`${at}: 'other'/comment boxes inside dynamic panels were dropped.`);
          return rest as Question;
        });
        if (el.minPanelCount) q.minPanels = el.minPanelCount;
        q.maxPanels = Math.min(50, el.maxPanelCount ?? 10);
        if (el.templateTitle) q.panelTitle = text(String(el.templateTitle).replace(/\{panelIndex\}/g, "{{panel.index}}"));
        if (el.panelAddText) q.addLabel = text(el.panelAddText);
        if (el.panelRemoveText) q.removeLabel = text(el.panelRemoveText);
        break;
      }
      default:
        warnings.push(`${at}: question type '${el.type}' is not supported and was skipped.`);
        return [];
    }
    return [q as Question];
  };

  const pages: Page[] = [];
  let welcome: Survey["welcome"];
  pagesIn.forEach((pg, i) => {
    const where = `page '${pg.name ?? i + 1}'`;
    const questions = elementsOf(pg).flatMap((el) => convert(el, where));
    if (i === 0 && src.firstPageIsStarted) {
      const intro = questions.filter((q) => q.type === "statement").map((q) => (typeof q.title === "string" ? q.title : ""));
      welcome = { title: text(pg.title) ?? text(src.title) ?? "Welcome", ...(intro.length || pg.description ? { message: [plain(text(pg.description)), ...intro].filter(Boolean).join("\n\n") } : {}), ...(src.startSurveyText ? { buttonLabel: text(src.startSurveyText)! } : {}) };
      if (questions.some((q) => q.type !== "statement")) warnings.push("The start page had questions; they were moved to the first page.");
      else return;
    }
    if (!questions.length) {
      warnings.push(`${where} had no supported questions and was skipped.`);
      return;
    }
    const page: Page = { id: pageIds[i]!, questions };
    if (pg.title) page.title = text(pg.title)!;
    if (pg.description) page.description = text(pg.description)!;
    const v = cond(pg.visibleIf, where);
    if (v) page.showIf = v;
    if (pg.questionsOrder === "random" || (src.questionsOrder === "random" && pg.questionsOrder !== "initial")) page.randomizeQuestions = true;
    if (pg.maxTimeToFinish) page.timeLimitSeconds = Math.max(5, pg.maxTimeToFinish);
    pages.push(page);
  });
  if (!pages.length) throw new Error("No supported questions found in this SurveyJS JSON.");

  // ---- endings --------------------------------------------------------------
  const endings: Ending[] = [{ id: toId("thanks", "e"), kind: "complete", title: "Thank you!", ...(src.completedHtml ? { message: plain(text(src.completedHtml))! } : {}) }];
  if (src.navigateToUrl) {
    if (RedirectUrl.safeParse(src.navigateToUrl).success) endings[0]!.redirectUrl = src.navigateToUrl;
    else warnings.push(`navigateToUrl "${String(src.navigateToUrl).slice(0, 80)}" was skipped: only http(s) redirects are allowed.`);
  }
  const last = pages[pages.length - 1]!;
  const addRule = (page: Page, rule: LogicRule) => (page.logic ??= []).push(rule);
  (Array.isArray(src.completedHtmlOnCondition) ? src.completedHtmlOnCondition : []).forEach((c: J, i: number) => {
    const when = cond(c.expression, `completedHtmlOnCondition[${i}]`);
    if (!when) return;
    const ending: Ending = { id: toId(`thanks_${i + 1}`, "e"), kind: "complete", title: "Thank you!", ...(c.html ? { message: plain(text(c.html))! } : {}) };
    endings.push(ending);
    addRule(last, { id: toId(`ending_${i + 1}`, "r"), if: when, then: [{ type: "end", ending: ending.id }] });
  });

  // ---- triggers -------------------------------------------------------------
  const pageOfQuestion = new Map<string, number>();
  pages.forEach((p, pi) =>
    p.questions.forEach((q) => {
      pageOfQuestion.set(q.id, pi);
      if (q.type === "panel") q.questions.forEach((c) => pageOfQuestion.set(c.id, pi));
    }),
  );
  /** A trigger becomes a rule on the page where the last question it reads is answered. */
  const ruleHome = (c: Condition): number => {
    const ids = JSON.stringify(c).match(/"question":"([^"]+)"|\{q\.([A-Za-z0-9_-]+)/g) ?? [];
    return Math.max(0, ...ids.map((m) => pageOfQuestion.get(m.replace(/^"question":"|"$|^\{q\./g, "")) ?? 0));
  };
  (Array.isArray(src.triggers) ? src.triggers : []).forEach((t: J, i: number) => {
    const when = cond(t.expression, `trigger ${i + 1}`);
    if (!when) return;
    const home = pages[ruleHome(when)]!;
    if (t.type === "complete") addRule(home, { id: toId(`trigger_${i + 1}`, "r"), if: when, then: [{ type: "end" }] });
    else if (t.type === "skip" && t.gotoName && byName.has(t.gotoName)) {
      const target = pageOfQuestion.get(byName.get(t.gotoName)!.id);
      if (target !== undefined && target > pages.indexOf(home)) addRule(home, { id: toId(`trigger_${i + 1}`, "r"), if: when, then: [{ type: "jumpTo", page: pages[target]!.id }] });
      else warnings.push(`trigger ${i + 1}: skip to '${t.gotoName}' is not a forward jump to another page and was skipped.`);
    } else if ((t.type === "setvalue" || t.type === "copyvalue" || t.type === "runexpression") && t.setToName && byName.has(t.setToName)) {
      // Setting another question's value becomes a pre-fill of that (later) question.
      const target = byName.get(t.setToName)!;
      const targetPage = pageOfQuestion.get(target.id);
      const value =
        t.type === "copyvalue" ? (byName.has(t.fromName) ? { expr: `{q.${byName.get(t.fromName)!.id}}` } : undefined)
        : t.type === "runexpression" ? (() => { const e = expr(t.runExpression, `trigger ${i + 1}`); return e ? { expr: printExpr(e) } : undefined; })()
        : t.setValue !== undefined && (typeof t.setValue !== "object" || t.setValue === null) ? { value: choiceValue(target, t.setValue) as string | number | boolean } : undefined;
      if (value && targetPage !== undefined && targetPage > pages.indexOf(home)) addRule(home, { id: toId(`trigger_${i + 1}`, "r"), if: when, then: [{ type: "setAnswer", question: target.id, ...value }] });
      else warnings.push(`trigger ${i + 1}: '${t.type}' into '${t.setToName}' needs a value and a question on a later page; skipped.`);
    } else warnings.push(`trigger ${i + 1}: '${t.type}' triggers are not supported; use a calculated value or logic rule instead.`);
  });

  // ---- survey ---------------------------------------------------------------
  const variables = (Array.isArray(src.calculatedValues) ? src.calculatedValues : []).flatMap((cv: J) => {
    const e = expr(cv.expression, `calculated value '${cv.name}'`);
    if (!e) return [];
    const numeric = /[-+*/%]|sum\(|avg\(|count\(|min\(|max\(|age\(|round\(/i.test(cv.expression);
    return [{ id: calcVars.get(cv.name)!, type: numeric ? ("number" as const) : ("text" as const), expression: printExpr(e) }];
  });
  const settings: J = {};
  if (src.showProgressBar === "off" || src.showProgressBar === false) settings.progressBar = false;
  if (src.showPrevButton === false) settings.allowBack = false;
  if (src.showQuestionNumbers === "off" || src.showQuestionNumbers === false) settings.showQuestionNumbers = false;
  else if (src.showQuestionNumbers === "on" || src.showQuestionNumbers === true) settings.showQuestionNumbers = true;
  if (src.maxTimeToFinish) settings.timeLimitSeconds = Math.max(10, src.maxTimeToFinish);
  if (src.showTimerPanel && src.showTimerPanel !== "none") settings.showTimer = src.showTimerPanel === "top" || src.showTimerPanel === "bottom" ? "both" : "none";

  const survey: Survey = {
    schemaVersion: SCHEMA_VERSION,
    ...(opts.id ? { id: opts.id } : {}),
    title: text(src.title) ?? "Imported survey",
    ...(src.description ? { description: text(src.description)! } : {}),
    ...(lang !== "en" ? { defaultLanguage: lang } : {}),
    ...(languages.size > 1 ? { languages: [lang, ...[...languages].filter((l) => l !== lang)] } : {}),
    ...(Object.keys(settings).length ? { settings } : {}),
    ...(variables.length ? { variables } : {}),
    ...(welcome ? { welcome } : {}),
    pages,
    endings,
    metadata: { importedFrom: "surveyjs" },
  };
  if (src.logo) survey.theme = { logoUrl: src.logo };
  return { survey, warnings };
}
