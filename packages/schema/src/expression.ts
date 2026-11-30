/**
 * Expressions: a small, safe formula language for calculated values,
 * conditions that JSON conditions can't express, and custom validators.
 * Our own parser and evaluator (no eval, no regex tricks), pure and
 * dependency-free so it runs in Node and browsers.
 *
 *   {q.age} >= 18 and {hidden.segment} == 'smb'
 *   iif({q.nps} >= 9, 'promoter', iif({q.nps} >= 7, 'passive', 'detractor'))
 *   sum({q.price} * {q.qty}, {var.shipping})
 *   age({q.birthday}) between... -> age({q.birthday}) >= 18
 *
 * References: {q.id}, {var.id}, {hidden.id}, {quiz.score}; sub-values with a
 * dot path ({q.matrix.row1}, {q.contact.email}); a bare {id} means a
 * question, then a variable, then a hidden field.
 * Operators: + - * / %  == != < <= > >= (= is ==)  and or not (&& || !).
 * Empty answers are null; arithmetic with null gives null (use sum() or
 * iif(isEmpty(...)) to treat empty as 0); comparisons with null are false
 * except == / != null.
 */

export type RefKind = "q" | "var" | "hidden" | "quiz" | "auto";

export type Expr =
  | { t: "lit"; v: string | number | boolean | null }
  | { t: "ref"; kind: RefKind; id: string; path: string[] }
  | { t: "arr"; items: Expr[] }
  | { t: "un"; op: "-" | "not"; a: Expr }
  | { t: "bin"; op: string; a: Expr; b: Expr }
  | { t: "call"; fn: string; args: Expr[] };

export class ExprError extends Error {
  constructor(
    message: string,
    public pos: number,
  ) {
    super(`${message} (at character ${pos + 1})`);
  }
}

/** What an expression can read. The engine builds one from a RunContext. */
export interface ExprScope {
  get(kind: Exclude<RefKind, "auto">, id: string): unknown;
  /** Resolve a bare {id}: question, then variable, then hidden field. */
  getAuto?(id: string): unknown;
  /** Clock for today()/age(); defaults to the real time. */
  now?: Date;
  /** IANA time zone whose calendar date today()/age() use; defaults to the server's (not UTC). */
  timeZone?: string;
}

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

type Tok = { k: "num" | "str" | "ref" | "id" | "op" | "end"; v: string; pos: number };

const OPS = ["==", "!=", "<=", ">=", "&&", "||", "<", ">", "=", "+", "-", "*", "/", "%", "!", "(", ")", ",", "[", "]"];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const start = i;
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      while (i < src.length && /[0-9.]/.test(src[i]!)) i++;
      if (/[eE]/.test(src[i] ?? "") && /[-+0-9]/.test(src[i + 1] ?? "")) {
        i += 2;
        while (i < src.length && /[0-9]/.test(src[i]!)) i++;
      }
      const v = src.slice(start, i);
      if (Number.isNaN(Number(v))) throw new ExprError(`Bad number '${v}'`, start);
      out.push({ k: "num", v, pos: start });
      continue;
    }
    if (c === "'" || c === '"') {
      let s = "";
      i++;
      while (i < src.length && src[i] !== c) {
        if (src[i] === "\\" && i + 1 < src.length) i++;
        s += src[i++];
      }
      if (i >= src.length) throw new ExprError("Unclosed string", start);
      i++;
      out.push({ k: "str", v: s, pos: start });
      continue;
    }
    if (c === "{") {
      const end = src.indexOf("}", i);
      if (end < 0) throw new ExprError("Unclosed {reference}", start);
      out.push({ k: "ref", v: src.slice(i + 1, end).trim(), pos: start });
      i = end + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      while (i < src.length && /[A-Za-z0-9_]/.test(src[i]!)) i++;
      out.push({ k: "id", v: src.slice(start, i), pos: start });
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExprError(`Unexpected '${c}'`, start);
    out.push({ k: "op", v: op, pos: start });
    i += op.length;
  }
  out.push({ k: "end", v: "", pos: src.length });
  return out;
}

// ---------------------------------------------------------------------------
// Parser (precedence climbing)
// ---------------------------------------------------------------------------

const REF_RE = /^(?:(q|var|hidden|quiz)\.)?([A-Za-z][A-Za-z0-9_-]*)((?:\.[A-Za-z0-9_-]+)*)$/;

function parseRef(tok: Tok): Expr {
  const m = REF_RE.exec(tok.v);
  if (!m) throw new ExprError(`Bad reference {${tok.v}}. Use {q.id}, {var.id}, {hidden.id} or {quiz.score}`, tok.pos);
  const path = m[3] ? m[3].slice(1).split(".") : [];
  return { t: "ref", kind: (m[1] as RefKind | undefined) ?? "auto", id: m[2]!, path };
}

const cache = new Map<string, Expr>();

/** Parse an expression; throws ExprError with a position on bad input. Results are cached. */
export function parseExpr(src: string): Expr {
  const hit = cache.get(src);
  if (hit) return hit;
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p]!;
  const isOp = (...vs: string[]) => (peek().k === "op" && vs.includes(peek().v)) || (peek().k === "id" && vs.includes(peek().v.toLowerCase()));
  const expect = (v: string) => {
    if (!isOp(v)) throw new ExprError(`Expected '${v}'`, peek().pos);
    p++;
  };

  const binary = (ops: string[], next: () => Expr, norm: Record<string, string> = {}): Expr => {
    let a = next();
    while (isOp(...ops)) {
      const raw = toks[p++]!.v.toLowerCase();
      a = { t: "bin", op: norm[raw] ?? raw, a, b: next() };
    }
    return a;
  };
  const or = (): Expr => binary(["||", "or"], and, { "||": "or" });
  const and = (): Expr => binary(["&&", "and"], not, { "&&": "and" });
  const not = (): Expr => {
    if (isOp("!", "not")) {
      p++;
      return { t: "un", op: "not", a: not() };
    }
    return cmp();
  };
  const cmp = (): Expr => {
    const a = add();
    if (isOp("==", "!=", "<", "<=", ">", ">=", "=")) {
      const op = toks[p++]!.v;
      return { t: "bin", op: op === "=" ? "==" : op, a, b: add() };
    }
    return a;
  };
  const add = (): Expr => binary(["+", "-"], mul);
  const mul = (): Expr => binary(["*", "/", "%"], unary);
  const unary = (): Expr => {
    if (isOp("-")) {
      p++;
      return { t: "un", op: "-", a: unary() };
    }
    return primary();
  };
  const primary = (): Expr => {
    const tok = toks[p++]!;
    switch (tok.k) {
      case "num":
        return { t: "lit", v: Number(tok.v) };
      case "str":
        return { t: "lit", v: tok.v };
      case "ref":
        return parseRef(tok);
      case "id": {
        const low = tok.v.toLowerCase();
        if (low === "true" || low === "false") return { t: "lit", v: low === "true" };
        if (low === "null" || low === "empty") return { t: "lit", v: null };
        if (!isOp("(")) throw new ExprError(`Unknown word '${tok.v}'. References need braces, e.g. {q.${tok.v}}`, tok.pos);
        const fn = FUNCTIONS[tok.v] ? tok.v : Object.keys(FUNCTIONS).find((f) => f.toLowerCase() === low);
        if (!fn) throw new ExprError(`Unknown function '${tok.v}'. Known: ${Object.keys(FUNCTIONS).join(", ")}`, tok.pos);
        p++;
        const args: Expr[] = [];
        if (!isOp(")")) {
          do args.push(or());
          while (isOp(",") && ++p);
        }
        expect(")");
        const [min, max] = FUNCTIONS[fn]!.arity;
        if (args.length < min || args.length > max) throw new ExprError(`${fn}() takes ${min === max ? min : `${min} to ${max === Infinity ? "any number of" : max}`} arguments`, tok.pos);
        return { t: "call", fn, args };
      }
      case "op":
        if (tok.v === "(") {
          const e = or();
          expect(")");
          return e;
        }
        if (tok.v === "[") {
          const items: Expr[] = [];
          if (!isOp("]")) {
            do items.push(or());
            while (isOp(",") && ++p);
          }
          expect("]");
          return { t: "arr", items };
        }
        throw new ExprError(`Unexpected '${tok.v}'`, tok.pos);
      case "end":
        throw new ExprError("Expression ends too early", tok.pos);
    }
  };

  const ast = or();
  if (peek().k !== "end") throw new ExprError(`Unexpected '${peek().v}'`, peek().pos);
  if (cache.size > 2000) cache.clear();
  cache.set(src, ast);
  return ast;
}

/** Write an expression tree back as text (parseExpr(printExpr(e)) gives the same tree). */
export function printExpr(e: Expr, top = true): string {
  const wrap = (s: string) => (top ? s : `(${s})`);
  switch (e.t) {
    case "lit":
      return typeof e.v === "string" ? `'${e.v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'` : String(e.v);
    case "ref":
      return `{${e.kind === "auto" ? "" : `${e.kind}.`}${[e.id, ...e.path].join(".")}}`;
    case "arr":
      return `[${e.items.map((x) => printExpr(x)).join(", ")}]`;
    case "un":
      return e.op === "not" ? wrap(`not ${printExpr(e.a, false)}`) : `-${printExpr(e.a, false)}`;
    case "bin":
      return wrap(`${printExpr(e.a, false)} ${e.op} ${printExpr(e.b, false)}`);
    case "call":
      return `${e.fn}(${e.args.map((x) => printExpr(x)).join(", ")})`;
  }
}

/** Every reference in an expression, for validation and dependency checks. */
export function exprRefs(e: Expr): { kind: RefKind; id: string; path: string[] }[] {
  switch (e.t) {
    case "ref":
      return [{ kind: e.kind, id: e.id, path: e.path }];
    case "arr":
      return e.items.flatMap(exprRefs);
    case "un":
      return exprRefs(e.a);
    case "bin":
      return [...exprRefs(e.a), ...exprRefs(e.b)];
    case "call":
      return e.args.flatMap(exprRefs);
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

export function isEmptyValue(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v as object).length === 0;
  return typeof v === "number" && Number.isNaN(v);
}

export function truthy(v: unknown): boolean {
  if (isEmptyValue(v)) return false;
  return v !== false && v !== 0 && v !== "false";
}

function num(v: unknown): number | null {
  if (isEmptyValue(v) || typeof v === "object") return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = Number(v);
  return Number.isNaN(n) ? null : n;
}

function looseEquals(a: unknown, b: unknown): boolean {
  if (isEmptyValue(a) || isEmptyValue(b)) return isEmptyValue(a) && isEmptyValue(b);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && b.every((x) => a.some((y) => looseEquals(x, y)));
  if (typeof a === "object" || typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
  if (typeof a === "number" || typeof b === "number") {
    const x = num(a);
    const y = num(b);
    if (x !== null && y !== null) return x === y;
  }
  return String(a).toLowerCase() === String(b).toLowerCase();
}

function flat(args: unknown[]): unknown[] {
  return args.flatMap((a) => (Array.isArray(a) ? flat(a) : [a]));
}

function nums(args: unknown[]): number[] {
  return flat(args)
    .map(num)
    .filter((n): n is number => n !== null);
}

function toDate(v: unknown): Date | null {
  if (v instanceof Date) return v;
  if (typeof v !== "string" && typeof v !== "number") return null;
  const d = new Date(typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function wholeYears(from: Date, to: Date): number {
  let y = to.getUTCFullYear() - from.getUTCFullYear();
  if (to.getUTCMonth() < from.getUTCMonth() || (to.getUTCMonth() === from.getUTCMonth() && to.getUTCDate() < from.getUTCDate())) y--;
  return y;
}

/**
 * Round in decimal, not binary: 1.005 is stored as 1.00499999..., so
 * multiplying by 100 first gives 100.49999 and 1.00. Shifting the decimal point
 * in the number's text ("1.005e2") keeps the digits the user typed.
 */
function roundTo(x: number, decimals: number): number {
  if (!Number.isFinite(x) || (decimals >= 0 && Math.abs(x) >= 2 ** 52)) return x; // no fraction left to round
  const shifted = Number(`${Math.abs(x)}e${decimals}`);
  const r = Number.isFinite(shifted) && !/e/i.test(String(Math.abs(x))) ? Number(`${Math.round(shifted)}e${-decimals}`) : Math.round(Math.abs(x) * 10 ** decimals) / 10 ** decimals;
  return x < 0 && r !== 0 ? -r : r;
}

type Fn = { arity: [number, number]; doc: string; f: (args: unknown[], scope: ExprScope) => unknown };
/**
 * Today's calendar date in the survey's time zone, as midnight UTC (the form
 * toDate gives 'YYYY-MM-DD' answers), so a respondent in Colombo at 01:00 gets
 * their own date, not UTC's previous day.
 */
const today = (s: ExprScope): Date => {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: s.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(s.now ?? new Date());
  return new Date(`${ymd}T00:00:00Z`);
};

/** Built-in functions. Names are case-insensitive in expressions. */
export const FUNCTIONS: Record<string, Fn> = {
  iif: { arity: [3, 3], doc: "iif(condition, then, else)", f: ([c, a, b]) => (truthy(c) ? a : b) },
  isEmpty: { arity: [1, 1], doc: "isEmpty(x): true when unanswered or empty", f: ([x]) => isEmptyValue(x) },
  notEmpty: { arity: [1, 1], doc: "notEmpty(x)", f: ([x]) => !isEmptyValue(x) },
  sum: { arity: [1, Infinity], doc: "sum(a, b, [list]...): empty values count as 0", f: (a) => nums(a).reduce((x, y) => x + y, 0) },
  avg: { arity: [1, Infinity], doc: "avg(...): mean of the non-empty numbers", f: (a) => (nums(a).length ? nums(a).reduce((x, y) => x + y, 0) / nums(a).length : null) },
  min: { arity: [1, Infinity], doc: "min(...)", f: (a) => (nums(a).length ? Math.min(...nums(a)) : null) },
  max: { arity: [1, Infinity], doc: "max(...)", f: (a) => (nums(a).length ? Math.max(...nums(a)) : null) },
  count: { arity: [1, 1], doc: "count(x): items in a list (selected options, dynamic panel entries), keys in a matrix answer", f: ([x]) => (Array.isArray(x) ? x.length : x && typeof x === "object" ? Object.keys(x).length : isEmptyValue(x) ? 0 : 1) },
  round: { arity: [1, 2], doc: "round(x, decimals = 0): halves away from zero, round(1.005, 2) = 1.01", f: ([x, d]) => (num(x) === null ? null : roundTo(num(x)!, Math.trunc(num(d) ?? 0))) },
  floor: { arity: [1, 1], doc: "floor(x)", f: ([x]) => (num(x) === null ? null : Math.floor(num(x)!)) },
  ceil: { arity: [1, 1], doc: "ceil(x)", f: ([x]) => (num(x) === null ? null : Math.ceil(num(x)!)) },
  abs: { arity: [1, 1], doc: "abs(x)", f: ([x]) => (num(x) === null ? null : Math.abs(num(x)!)) },
  pow: { arity: [2, 2], doc: "pow(x, y)", f: ([x, y]) => (num(x) === null || num(y) === null ? null : num(x)! ** num(y)!) },
  contains: {
    arity: [2, 2],
    doc: "contains(listOrText, value): list membership or case-insensitive substring",
    f: ([h, n]) => (Array.isArray(h) ? h.some((x) => looseEquals(x, n)) : !isEmptyValue(h) && String(h).toLowerCase().includes(String(n ?? "").toLowerCase())),
  },
  containsAny: {
    arity: [2, 2],
    doc: "containsAny(answer, [values]): the answer (or list of answers) includes at least one of the values",
    f: ([h, l]) => (Array.isArray(l) ? l : [l]).some((n) => (Array.isArray(h) ? h.some((x) => looseEquals(x, n)) : looseEquals(h, n))),
  },
  containsAll: {
    arity: [2, 2],
    doc: "containsAll(answer, [values]): the answer includes every value",
    f: ([h, l]) => !isEmptyValue(h) && (Array.isArray(l) ? l : [l]).every((n) => (Array.isArray(h) ? h.some((x) => looseEquals(x, n)) : looseEquals(h, n))),
  },
  length: { arity: [1, 1], doc: "length(textOrList)", f: ([x]) => (Array.isArray(x) ? x.length : isEmptyValue(x) ? 0 : String(x).length) },
  upper: { arity: [1, 1], doc: "upper(text)", f: ([x]) => (isEmptyValue(x) ? null : String(x).toUpperCase()) },
  lower: { arity: [1, 1], doc: "lower(text)", f: ([x]) => (isEmptyValue(x) ? null : String(x).toLowerCase()) },
  concat: { arity: [1, Infinity], doc: "concat(a, b, ...): joins texts, empty values become ''", f: (a) => a.map((x) => (isEmptyValue(x) ? "" : String(x))).join("") },
  number: { arity: [1, 1], doc: "number(x): null when not a number", f: ([x]) => num(x) },
  text: { arity: [1, 1], doc: "text(x)", f: ([x]) => (isEmptyValue(x) ? "" : String(x)) },
  pluck: {
    arity: [2, 2],
    doc: "pluck(list, 'field'): one field from every dynamic panel entry or dynamic matrix row, e.g. sum(pluck({q.kids}, 'age'))",
    f: ([l, k]) => (Array.isArray(l) ? l.map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>)[String(k)] : undefined)) : []),
  },
  today: { arity: [0, 1], doc: "today(addDays = 0): 'YYYY-MM-DD'", f: ([d], s) => isoDate(new Date(today(s).getTime() + (num(d) ?? 0) * 86_400_000)) },
  age: { arity: [1, 1], doc: "age(birthDate): whole years until today", f: ([b], s) => (toDate(b) ? wholeYears(toDate(b)!, today(s)) : null) },
  dateDiff: {
    arity: [2, 3],
    doc: "dateDiff(from, to, 'days' | 'months' | 'years' = 'days')",
    f: ([a, b, unit]) => {
      const x = toDate(a);
      const y = toDate(b);
      if (!x || !y) return null;
      const u = String(unit ?? "days");
      if (u === "years") return wholeYears(x, y);
      if (u === "months") return (y.getUTCFullYear() - x.getUTCFullYear()) * 12 + y.getUTCMonth() - x.getUTCMonth() - (y.getUTCDate() < x.getUTCDate() ? 1 : 0);
      return Math.round((y.getTime() - x.getTime()) / 86_400_000);
    },
  },
  year: { arity: [1, 1], doc: "year(date)", f: ([d]) => toDate(d)?.getUTCFullYear() ?? null },
  month: { arity: [1, 1], doc: "month(date): 1-12", f: ([d]) => (toDate(d) ? toDate(d)!.getUTCMonth() + 1 : null) },
  day: { arity: [1, 1], doc: "day(date): 1-31", f: ([d]) => toDate(d)?.getUTCDate() ?? null },
};

function lookup(e: Extract<Expr, { t: "ref" }>, scope: ExprScope): unknown {
  let v = e.kind === "auto" ? (scope.getAuto ? scope.getAuto(e.id) : scope.get("q", e.id)) : scope.get(e.kind, e.id);
  for (const key of e.path) {
    if (v === null || v === undefined || typeof v !== "object") return null;
    v = Array.isArray(v) && /^\d+$/.test(key) ? v[Number(key)] : (v as Record<string, unknown>)[key];
  }
  return v === undefined ? null : v;
}

function arith(op: string, a: unknown, b: unknown): unknown {
  if (op === "+" && (typeof a === "string" || typeof b === "string") && (num(a) === null || num(b) === null)) {
    return isEmptyValue(a) && isEmptyValue(b) ? null : `${isEmptyValue(a) ? "" : String(a)}${isEmptyValue(b) ? "" : String(b)}`;
  }
  const x = num(a);
  const y = num(b);
  if (x === null || y === null) return null;
  switch (op) {
    case "+":
      return x + y;
    case "-":
      return x - y;
    case "*":
      return x * y;
    case "/":
      return y === 0 ? null : x / y;
    default:
      return y === 0 ? null : x % y;
  }
}

function order(op: string, a: unknown, b: unknown): boolean {
  if (isEmptyValue(a) || isEmptyValue(b)) return false;
  const x = num(a);
  const y = num(b);
  const [l, r] = x !== null && y !== null ? [x, y] : [String(a), String(b)];
  return op === "<" ? l < r : op === "<=" ? l <= r : op === ">" ? l > r : l >= r;
}

function evalAst(e: Expr, scope: ExprScope): unknown {
  switch (e.t) {
    case "lit":
      return e.v;
    case "ref":
      return lookup(e, scope);
    case "arr":
      return e.items.map((x) => evalAst(x, scope));
    case "un":
      return e.op === "not" ? !truthy(evalAst(e.a, scope)) : num(evalAst(e.a, scope)) === null ? null : -num(evalAst(e.a, scope))!;
    case "call": {
      // iif is lazy so a branch can't fail when it isn't taken.
      if (e.fn === "iif") return truthy(evalAst(e.args[0]!, scope)) ? evalAst(e.args[1]!, scope) : evalAst(e.args[2]!, scope);
      return FUNCTIONS[e.fn]!.f(
        e.args.map((a) => evalAst(a, scope)),
        scope,
      );
    }
    case "bin": {
      if (e.op === "and") return truthy(evalAst(e.a, scope)) && truthy(evalAst(e.b, scope));
      if (e.op === "or") return truthy(evalAst(e.a, scope)) || truthy(evalAst(e.b, scope));
      const a = evalAst(e.a, scope);
      const b = evalAst(e.b, scope);
      if (e.op === "==") return looseEquals(a, b);
      if (e.op === "!=") return !looseEquals(a, b);
      if (["<", "<=", ">", ">="].includes(e.op)) return order(e.op, a, b);
      return arith(e.op, a, b);
    }
  }
}

/**
 * Evaluate an expression. Never throws at run time: a syntax error or a
 * failing function gives null (validateSurvey reports syntax errors first).
 */
export function evalExpr(src: string | Expr, scope: ExprScope): unknown {
  try {
    const v = evalAst(typeof src === "string" ? parseExpr(src) : src, scope);
    return typeof v === "number" && !Number.isFinite(v) ? null : v;
  } catch {
    return null;
  }
}
