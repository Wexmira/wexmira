/**
 * Turns a survey + responses into a flat, typed table: one column per
 * variable, with labels and value labels. CSV, XLSX and SPSS writers all use
 * this, so the three exports always have the same columns and codes.
 *
 * Coding rules (SPSS-friendly, the usual market-research layout):
 * single_choice / dropdown: one numeric column, option value (or 1..n), value labels
 * multiple_choice: one 0/1 column per option (name_optionId), plus _other text
 * ranking: one column per option holding its rank (1 = top)
 * matrix: one column per row (name_rowId), column value (or 1..n); multiple = 0/1 per row x column
 * rating / nps / csat / ces / number: numeric; boolean: 1/0 labelled Yes/No
 * open_text / date / file_upload: string
 */
import { allQuestions, choiceOptions, defaultLanguage, isAnswerable, text, type Survey } from "@wexmira/schema";

export type Measure = "nominal" | "ordinal" | "scale";

export interface Column {
  name: string;
  label: string;
  type: "number" | "string" | "datetime";
  measure: Measure;
  valueLabels?: { value: number; label: string }[];
  /** Extract the cell from one response. */
  get: (r: ExportResponse) => number | string | null;
}

export interface ExportResponse {
  id: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
  language: string | null;
  answers: Record<string, unknown>;
  otherText?: Record<string, string>;
  comments?: Record<string, string>;
  hidden?: Record<string, string>;
  variables?: Record<string, unknown>;
}

export interface ExportOptions {
  language?: string;
  /** Include response metadata (id, status, dates). Default true. */
  meta?: boolean;
  /** Use option labels instead of codes in CSV/XLSX. Default false (codes). */
  labels?: boolean;
}

const code = (value: unknown, i: number) => (typeof value === "number" ? value : i + 1);

export function buildColumns(survey: Survey, opts: ExportOptions = {}): Column[] {
  const lang = opts.language ?? defaultLanguage(survey);
  const fb = defaultLanguage(survey);
  const t = (v: Parameters<typeof text>[0]) => text(v, lang, fb);
  const cols: Column[] = [];

  if (opts.meta !== false) {
    cols.push(
      { name: "response_id", label: "Response ID", type: "string", measure: "nominal", get: (r) => r.id },
      { name: "status", label: "Status", type: "string", measure: "nominal", get: (r) => r.status },
      { name: "started_at", label: "Started", type: "datetime", measure: "scale", get: (r) => r.startedAt },
      { name: "completed_at", label: "Completed", type: "datetime", measure: "scale", get: (r) => r.completedAt },
      { name: "language", label: "Language", type: "string", measure: "nominal", get: (r) => r.language },
    );
  }
  for (const h of survey.hiddenFields ?? []) {
    cols.push({ name: h.id, label: h.description ?? h.id, type: "string", measure: "nominal", get: (r) => r.hidden?.[h.id] ?? null });
  }

  for (const q of allQuestions(survey)) {
    if (!isAnswerable(q)) continue;
    const title = t(q.title);
    const a = (r: ExportResponse) => r.answers[q.id];
    const options = "options" in q ? choiceOptions(survey, q) : [];
    switch (q.type) {
      case "single_choice":
      case "dropdown": {
        const vl = options.map((o, i) => ({ value: code(o.value, i), label: t(o.label) }));
        const other = "allowOther" in q && q.allowOther;
        if (other) vl.push({ value: 99, label: t(q.otherLabel ?? "Other") });
        cols.push({
          name: q.id,
          label: title,
          type: "number",
          measure: "nominal",
          valueLabels: vl,
          get: (r) => {
            const v = a(r);
            if (v === "other" && other) return 99;
            const i = options.findIndex((o) => o.id === v);
            return i < 0 ? null : code(options[i]!.value, i);
          },
        });
        if (other) cols.push({ name: `${q.id}_other`, label: `${title} - Other (text)`, type: "string", measure: "nominal", get: (r) => r.otherText?.[q.id] ?? null });
        break;
      }
      case "multiple_choice": {
        const opts01 = [...options.map((o) => ({ id: o.id, label: t(o.label) })), ...(q.allowOther ? [{ id: "other", label: t(q.otherLabel ?? "Other") }] : [])];
        for (const o of opts01) {
          cols.push({
            name: `${q.id}_${o.id}`,
            label: `${title} - ${o.label}`,
            type: "number",
            measure: "nominal",
            valueLabels: [
              { value: 0, label: "Not selected" },
              { value: 1, label: "Selected" },
            ],
            get: (r) => {
              const v = a(r);
              return Array.isArray(v) ? (v.includes(o.id) ? 1 : 0) : null;
            },
          });
        }
        if (q.allowOther) cols.push({ name: `${q.id}_other_text`, label: `${title} - Other (text)`, type: "string", measure: "nominal", get: (r) => r.otherText?.[q.id] ?? null });
        break;
      }
      case "ranking":
        for (const o of options) {
          cols.push({
            name: `${q.id}_${o.id}`,
            label: `${title} - rank of ${t(o.label)}`,
            type: "number",
            measure: "ordinal",
            get: (r) => {
              const v = a(r);
              if (!Array.isArray(v)) return null;
              const i = v.indexOf(o.id);
              return i < 0 ? null : i + 1;
            },
          });
        }
        break;
      case "matrix": {
        const vl = q.columns.map((c, i) => ({ value: code(c.value, i), label: t(c.label) }));
        for (const row of q.rows) {
          if (q.multiple) {
            for (const c of q.columns) {
              cols.push({
                name: `${q.id}_${row.id}_${c.id}`,
                label: `${title} - ${t(row.label)} - ${t(c.label)}`,
                type: "number",
                measure: "nominal",
                get: (r) => {
                  const v = a(r) as Record<string, unknown> | undefined;
                  const cell = v?.[row.id];
                  return v === undefined ? null : Array.isArray(cell) && cell.includes(c.id) ? 1 : 0;
                },
              });
            }
          } else {
            cols.push({
              name: `${q.id}_${row.id}`,
              label: `${title} - ${t(row.label)}`,
              type: "number",
              measure: "ordinal",
              valueLabels: vl,
              get: (r) => {
                const v = a(r) as Record<string, unknown> | undefined;
                const i = q.columns.findIndex((c) => c.id === v?.[row.id]);
                return i < 0 ? null : code(q.columns[i]!.value, i);
              },
            });
          }
        }
        break;
      }
      case "rating":
      case "nps":
      case "csat":
      case "ces":
        cols.push({
          name: q.id,
          label: title,
          type: "number",
          measure: q.type === "nps" || q.type === "rating" ? "scale" : "ordinal",
          ...(q.minLabel || q.maxLabel
            ? {
                valueLabels: [
                  ...(q.minLabel ? [{ value: q.type === "nps" ? 0 : q.type === "rating" ? (q.min ?? 1) : 1, label: t(q.minLabel) }] : []),
                  ...(q.maxLabel ? [{ value: q.type === "nps" ? 10 : q.type === "rating" ? (q.max ?? 5) : (q.scale ?? (q.type === "ces" ? 7 : 5)), label: t(q.maxLabel) }] : []),
                ],
              }
            : {}),
          get: (r) => (typeof a(r) === "number" ? (a(r) as number) : null),
        });
        break;
      case "boolean":
        cols.push({
          name: q.id,
          label: title,
          type: "number",
          measure: "nominal",
          valueLabels: [
            { value: 1, label: t(q.trueLabel ?? "Yes") },
            { value: 0, label: t(q.falseLabel ?? "No") },
          ],
          get: (r) => (a(r) === true ? 1 : a(r) === false ? 0 : null),
        });
        break;
      case "open_text":
        if (q.inputType === "number") {
          cols.push({ name: q.id, label: title, type: "number", measure: "scale", get: (r) => (a(r) === undefined || a(r) === "" ? null : Number(a(r))) });
        } else {
          cols.push({ name: q.id, label: title, type: "string", measure: "nominal", get: (r) => (a(r) === undefined ? null : String(a(r))) });
        }
        break;
      case "date":
        cols.push({ name: q.id, label: title, type: "string", measure: "nominal", get: (r) => (typeof a(r) === "string" ? (a(r) as string) : null) });
        break;
      case "file_upload":
        cols.push({ name: q.id, label: title, type: "string", measure: "nominal", get: (r) => (Array.isArray(a(r)) ? (a(r) as string[]).join(";") : null) });
        break;
    }
    if ("allowComment" in q && q.allowComment) {
      cols.push({ name: `${q.id}_comment`, label: `${title} - Comment`, type: "string", measure: "nominal", get: (r) => r.comments?.[q.id] ?? null });
    }
  }

  for (const v of survey.variables ?? []) {
    cols.push({
      name: `var_${v.id}`,
      label: `Variable ${v.id}`,
      type: v.type === "number" ? "number" : "string",
      measure: v.type === "number" ? "scale" : "nominal",
      get: (r) => {
        const x = r.variables?.[v.id];
        return x === undefined ? null : v.type === "number" ? Number(x) : String(x);
      },
    });
  }
  return cols;
}

/** Cell for CSV/XLSX: codes, or value labels when opts.labels is set. */
export function displayCell(col: Column, r: ExportResponse, labels: boolean): string | number | null {
  const v = col.get(r);
  if (labels && typeof v === "number" && col.valueLabels) return col.valueLabels.find((l) => l.value === v)?.label ?? v;
  return v;
}
