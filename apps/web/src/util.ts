/** Small display helpers: localized text, conditions and rule actions in plain words. */
import type { Action, Condition, Survey } from "@wexmira/schema";

export type LText = string | Record<string, string> | undefined;

export function lt(value: LText, lang: string): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  return value[lang] ?? Object.values(value)[0] ?? "";
}

/** Replace the text for one language, keeping the other translations. */
export function setLt(value: LText, lang: string, next: string, defaultLang: string): string | Record<string, string> {
  if (value === undefined || typeof value === "string") return lang === defaultLang ? next : { [defaultLang]: value ?? "", [lang]: next };
  return { ...value, [lang]: next };
}

const OPS: Record<string, string> = {
  equals: "=",
  notEquals: "≠",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  between: "between",
  contains: "contains",
  notContains: "does not contain",
  includesAny: "includes any of",
  includesAll: "includes all of",
  includesNone: "includes none of",
  answered: "is answered",
  notAnswered: "is not answered",
};

const val = (v: unknown) => (Array.isArray(v) ? `[${v.join(", ")}]` : typeof v === "string" ? `"${v}"` : String(v));

export function conditionText(c: Condition): string {
  if ("all" in c) return c.all.map((x) => paren(x)).join(" and ");
  if ("any" in c) return c.any.map((x) => paren(x)).join(" or ");
  if ("not" in c) return `not ${paren(c.not)}`;
  if ("expr" in c) return c.expr;
  const subject = "question" in c ? `${c.question}${c.row ? `.${c.row}` : ""}` : "variable" in c ? `var.${c.variable}` : `hidden.${c.hidden}`;
  return `${subject} ${OPS[c.op] ?? c.op}${c.value !== undefined ? ` ${val(c.value)}` : ""}`;
}

const paren = (c: Condition) => ("all" in c || "any" in c ? `(${conditionText(c)})` : conditionText(c));

export function actionText(a: Action, survey: Survey): string {
  switch (a.type) {
    case "jumpTo":
      return `jump to page ${a.page}`;
    case "end": {
      const e = survey.endings?.find((x) => x.id === a.ending);
      return `end with ${a.ending ?? "default ending"}${e?.kind && e.kind !== "complete" ? ` (${e.kind})` : ""}`;
    }
    case "setVariable":
      return a.add !== undefined ? `${a.variable} += ${a.add}` : a.expr !== undefined ? `${a.variable} = ${a.expr}` : `${a.variable} = ${val(a.value)}`;
    case "setAnswer":
      return `pre-fill ${a.question} with ${a.expr ?? val(a.value)}`;
  }
}

let dateFormat = "locale";
/** Admin > Localisation > Date format (set when the instance settings load). */
export const setDateFormat = (f: unknown) => void (dateFormat = typeof f === "string" ? f : "locale");

export const fmtDate = (iso: string | null | undefined) => {
  if (!iso) return "–";
  const d = new Date(iso);
  if (dateFormat === "locale") return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const p = (n: number) => String(n).padStart(2, "0");
  const [y, m, day, time] = [d.getFullYear(), p(d.getMonth() + 1), p(d.getDate()), `${p(d.getHours())}:${p(d.getMinutes())}`];
  return dateFormat === "dmy" ? `${day}/${m}/${y} ${time}` : dateFormat === "mdy" ? `${m}/${day}/${y} ${time}` : `${y}-${m}-${day} ${time}`;
};

/** Bytes as KB / MB / GB. */
export const fmtBytes = (n: number | null | undefined) => {
  if (n === null || n === undefined) return "–";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 && i ? 1 : 0)} ${units[i]}`;
};

/** A free id like q3 / q4 for a new question or page. */
export function freeId(survey: Survey, prefix: string): string {
  const used = new Set<string>(JSON.stringify(survey).match(/"id":"([^"]+)"/g)?.map((m) => m.slice(6, -1)) ?? []);
  for (let i = 1; ; i++) if (!used.has(`${prefix}${i}`)) return `${prefix}${i}`;
}

/** A random UUID v4; crypto.randomUUID only exists on https and localhost, so fall back to getRandomValues. */
export function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
