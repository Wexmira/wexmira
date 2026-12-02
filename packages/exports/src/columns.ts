/**
 * Turns a survey + responses into a flat, typed table: one column per
 * variable, with labels and value labels. CSV, XLSX and SPSS writers all use
 * this, so the three exports always have the same columns and codes.
 *
 * Coding rules (SPSS-friendly, the usual market-research layout):
 * single_choice / dropdown: one numeric column, option value (or 1..n), value labels
 * multiple_choice: one 0/1 column per option (name_optionId), plus _other text
 * ranking: one column per option holding its rank (1 = top); top-N: items left out of the top are empty
 * matrix: one column per row (name_rowId), column value (or 1..n); multiple = 0/1 per row x column
 * rating / nps / csat / ces / number: numeric; boolean: 1/0 labelled Yes/No
 * open_text / file_upload: string; date: a date (SPSS DATE11, XLSX date cell)
 * tagbox, image_picker (multiple): like multiple_choice; image_picker (single): like single_choice
 * multiple_text: one column per item (name_itemId); slider: numeric, range = name_low / name_high
 * signature: 1/0 signed (the image stays in the JSON export); expression: number or string
 * matrix_dropdown: one column per row x column (name_rowId_colId; multiple_choice cells 0/1 per option)
 * matrix_dynamic: the same per row slot 1..maxRows (name_1_colId)
 * dynamic_panel: name_count, then every template question per entry slot 1..maxPanels (name_1_questionId...)
 */
import { allQuestions, choiceOptions, defaultLanguage, isAnswerable, rankingLimits, text, type AnswerableQuestion, type Question, type Survey } from "@wexmira/schema";

export type Measure = "nominal" | "ordinal" | "scale";

export interface Column {
  name: string;
  label: string;
  /** date: a calendar day (YYYY-MM-DD in CSV, a date cell in XLSX, an SPSS DATE variable). */
  type: "number" | "string" | "datetime" | "date";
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
  meta?: { quiz?: { score: number; percent: number; passed?: boolean }; skipped?: string[] };
  hidden?: Record<string, string>;
  variables?: Record<string, unknown>;
  /** Consent decisions by consent item id (privacy.consent): granted, refused, or granted and later withdrawn. */
  consents?: Record<string, "granted" | "refused" | "withdrawn">;
}

export interface ExportOptions {
  language?: string;
  /** Include response metadata (id, status, dates). Default true. */
  meta?: boolean;
  /** Use option labels instead of codes in CSV/XLSX. Default false (codes). */
  labels?: boolean;
  /** Only these questions (ids as in the survey; a panel's or dynamic panel's id brings all its questions). Default: all. */
  questions?: string[];
}

const code = (value: unknown, i: number) => (typeof value === "number" ? value : i + 1);
const selected01 = [
  { value: 0, label: "Not selected" },
  { value: 1, label: "Selected" },
];
const yesNo = (yes: string, no: string) => [
  { value: 1, label: yes },
  { value: 0, label: no },
];
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

type CellColumn = Extract<Question, { type: "matrix_dropdown" }>["columns"][number];

/** Columns for one matrix cell (one column, or one 0/1 column per option for multiple_choice cells). */
function cellColumns(name: string, label: string, col: CellColumn, shared: CellColumn["options"], t: (v: Parameters<typeof text>[0]) => string, get: (r: ExportResponse) => unknown): Column[] {
  const opts = col.options ?? shared ?? [];
  switch (col.cellType) {
    case "dropdown":
    case "single_choice":
      return [
        {
          name,
          label,
          type: "number",
          measure: "nominal",
          valueLabels: opts.map((o, i) => ({ value: code(o.value, i), label: t(o.label) })),
          get: (r) => {
            const i = opts.findIndex((o) => o.id === get(r));
            return i < 0 ? null : code(opts[i]!.value, i);
          },
        },
      ];
    case "multiple_choice":
      return opts.map((o) => ({
        name: `${name}_${o.id}`,
        label: `${label} - ${t(o.label)}`,
        type: "number" as const,
        measure: "nominal" as const,
        valueLabels: selected01,
        get: (r: ExportResponse) => {
          const v = get(r);
          return Array.isArray(v) ? (v.includes(o.id) ? 1 : 0) : null;
        },
      }));
    case "boolean":
      return [{ name, label, type: "number", measure: "nominal", valueLabels: yesNo("Yes", "No"), get: (r) => (get(r) === true ? 1 : get(r) === false ? 0 : null) }];
    case "number":
    case "rating":
      return [{ name, label, type: "number", measure: col.cellType === "rating" ? "ordinal" : "scale", get: (r) => (typeof get(r) === "number" ? (get(r) as number) : get(r) === undefined || get(r) === "" ? null : Number(get(r))) }];
    case "text":
      return [{ name, label, type: "string", measure: "nominal", get: (r) => (get(r) === undefined || get(r) === null ? null : String(get(r))) }];
  }
}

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
  // One column per consent item (GDPR accountability): 1 agreed, 0 refused, 2 agreed and later withdrawn.
  const CONSENT_CODE = { granted: 1, refused: 0, withdrawn: 2 } as const;
  for (const c of survey.privacy?.consent?.items ?? []) {
    cols.push({
      name: `consent_${c.id}`,
      label: `Consent: ${t(c.label)}`,
      type: "number",
      measure: "nominal",
      valueLabels: [
        { value: 1, label: "Agreed" },
        { value: 0, label: "Refused" },
        { value: 2, label: "Withdrawn" },
      ],
      get: (r) => {
        const v = r.consents?.[c.id];
        return v ? CONSENT_CODE[v] : null;
      },
    });
  }

  /** Columns for one question; base is the column name (prefix for multi-column questions). */
  const emit = (q: AnswerableQuestion, base: string, title: string, a: (r: ExportResponse) => unknown) => {
    const options = "options" in q ? choiceOptions(survey, q) : [];
    switch (q.type) {
      case "single_choice":
      case "dropdown": {
        const vl = options.map((o, i) => ({ value: code(o.value, i), label: t(o.label) }));
        const other = "allowOther" in q && q.allowOther;
        if (other) vl.push({ value: 99, label: t(q.otherLabel ?? "Other") });
        cols.push({
          name: base,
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
        if (other) cols.push({ name: `${base}_other`, label: `${title} - Other (text)`, type: "string", measure: "nominal", get: (r) => r.otherText?.[q.id] ?? null });
        break;
      }
      case "image_picker":
        if (!q.multiple) {
          cols.push({
            name: base,
            label: title,
            type: "number",
            measure: "nominal",
            valueLabels: options.map((o, i) => ({ value: code(o.value, i), label: t(o.label) })),
            get: (r) => {
              const i = options.findIndex((o) => o.id === a(r));
              return i < 0 ? null : code(options[i]!.value, i);
            },
          });
          break;
        }
      // falls through: multiple pictures are coded like multiple_choice
      case "multiple_choice":
      case "tagbox": {
        const allowOther = "allowOther" in q && q.allowOther === true;
        const otherLabel = "otherLabel" in q ? q.otherLabel : undefined;
        const opts01 = [...options.map((o) => ({ id: o.id, label: t(o.label) })), ...(allowOther ? [{ id: "other", label: t(otherLabel ?? "Other") }] : [])];
        for (const o of opts01) {
          cols.push({
            name: `${base}_${o.id}`,
            label: `${title} - ${o.label}`,
            type: "number",
            measure: "nominal",
            valueLabels: selected01,
            // Seen with nothing selected is 0 in every option; never shown (skipped by logic, not reached) is missing.
            get: (r) => {
              const v = a(r);
              return Array.isArray(v) ? (v.includes(o.id) ? 1 : 0) : r.meta?.skipped?.includes(q.id) ? 0 : null;
            },
          });
        }
        if (allowOther) cols.push({ name: `${base}_other_text`, label: `${title} - Other (text)`, type: "string", measure: "nominal", get: (r) => r.otherText?.[q.id] ?? null });
        break;
      }
      case "ranking": {
        const lim = rankingLimits(q, options.length);
        const note = lim.mode === "top" ? ` (top ${lim.max}, empty = not ranked)` : "";
        for (const o of options) {
          cols.push({
            name: `${base}_${o.id}`,
            label: `${title} - rank of ${t(o.label)}${note}`,
            type: "number",
            measure: "ordinal",
            get: (r) => {
              const v = a(r);
              if (!Array.isArray(v)) return null;
              const i = v.indexOf(o.id);
              return i < 0 || i >= lim.max ? null : i + 1;
            },
          });
        }
        break;
      }
      case "matrix": {
        const vl = q.columns.map((c, i) => ({ value: code(c.value, i), label: t(c.label) }));
        for (const row of q.rows) {
          if (q.multiple) {
            for (const c of q.columns) {
              cols.push({
                name: `${base}_${row.id}_${c.id}`,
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
              name: `${base}_${row.id}`,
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
          name: base,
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
          name: base,
          label: title,
          type: "number",
          measure: "nominal",
          valueLabels: yesNo(t(q.trueLabel ?? "Yes"), t(q.falseLabel ?? "No")),
          get: (r) => (a(r) === true ? 1 : a(r) === false ? 0 : null),
        });
        break;
      case "open_text":
        if (q.inputType === "number") {
          cols.push({ name: base, label: title, type: "number", measure: "scale", get: (r) => (a(r) === undefined || a(r) === "" ? null : Number(a(r))) });
        } else {
          cols.push({ name: base, label: title, type: "string", measure: "nominal", get: (r) => (a(r) === undefined ? null : String(a(r))) });
        }
        break;
      case "multiple_text":
        for (const item of q.items) {
          const num = item.inputType === "number";
          cols.push({
            name: `${base}_${item.id}`,
            label: `${title} - ${t(item.label)}`,
            type: num ? "number" : "string",
            measure: num ? "scale" : "nominal",
            get: (r) => {
              const v = a(r);
              const x = isRecord(v) ? v[item.id] : undefined;
              return x === undefined || x === null || x === "" ? null : num ? Number(x) : String(x);
            },
          });
        }
        break;
      case "slider":
        if (q.range) {
          (["low", "high"] as const).forEach((end, i) =>
            cols.push({ name: `${base}_${end}`, label: `${title} - ${end}`, type: "number", measure: "scale", get: (r) => (Array.isArray(a(r)) ? ((a(r) as number[])[i] ?? null) : null) }),
          );
        } else {
          cols.push({ name: base, label: title, type: "number", measure: "scale", get: (r) => (typeof a(r) === "number" ? (a(r) as number) : null) });
        }
        break;
      case "signature":
        cols.push({ name: base, label: `${title} (signed)`, type: "number", measure: "nominal", valueLabels: yesNo("Signed", "Not signed"), get: (r) => (typeof a(r) === "string" && a(r) !== "" ? 1 : 0) });
        break;
      case "expression": {
        const num = q.format !== "text";
        cols.push({ name: base, label: title, type: num ? "number" : "string", measure: num ? "scale" : "nominal", get: (r) => (a(r) === undefined || a(r) === null ? null : num ? Number(a(r)) : String(a(r))) });
        break;
      }
      case "matrix_dropdown":
        for (const row of q.rows) {
          for (const col of q.columns) {
            cols.push(
              ...cellColumns(`${base}_${row.id}_${col.id}`, `${title} - ${t(row.label)} - ${t(col.label)}`, col, q.cellOptions, t, (r) => {
                const v = a(r);
                const cells = isRecord(v) ? v[row.id] : undefined;
                return isRecord(cells) ? cells[col.id] : undefined;
              }),
            );
          }
        }
        break;
      case "matrix_dynamic":
        for (let n = 1; n <= (q.maxRows ?? 10); n++) {
          for (const col of q.columns) {
            cols.push(
              ...cellColumns(`${base}_${n}_${col.id}`, `${title} - row ${n} - ${t(col.label)}`, col, q.cellOptions, t, (r) => {
                const v = a(r);
                const cells = Array.isArray(v) ? v[n - 1] : undefined;
                return isRecord(cells) ? cells[col.id] : undefined;
              }),
            );
          }
        }
        break;
      case "date":
        cols.push({ name: base, label: title, type: "date", measure: "scale", get: (r) => (typeof a(r) === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a(r) as string) ? (a(r) as string) : null) });
        break;
      case "file_upload":
        cols.push({ name: base, label: title, type: "string", measure: "nominal", get: (r) => (Array.isArray(a(r)) ? (a(r) as string[]).join(";") : null) });
        break;
    }
    if ("allowComment" in q && q.allowComment) {
      cols.push({ name: `${base}_comment`, label: `${title} - Comment`, type: "string", measure: "nominal", get: (r) => r.comments?.[q.id] ?? null });
    }
  };

  // A panel id selects the questions inside it.
  const wanted = opts.questions ? new Set(opts.questions) : null;
  if (wanted) for (const q of allQuestions(survey)) if (q.type === "panel" && wanted.has(q.id)) for (const c of q.questions) wanted.add(c.id);

  for (const q of allQuestions(survey)) {
    if (!isAnswerable(q)) continue;
    if (wanted && !wanted.has(q.id)) continue;
    if (q.type === "dynamic_panel") {
      const entries = (r: ExportResponse) => (Array.isArray(r.answers[q.id]) ? (r.answers[q.id] as unknown[]) : null);
      cols.push({ name: `${q.id}_count`, label: `${t(q.title)} - number of entries`, type: "number", measure: "scale", get: (r) => entries(r)?.length ?? null });
      for (let n = 1; n <= (q.maxPanels ?? 10); n++) {
        for (const tq of q.template as Question[]) {
          if (!isAnswerable(tq)) continue;
          emit(tq, `${q.id}_${n}_${tq.id}`, `${t(q.title)} - ${n} - ${t(tq.title)}`, (r) => {
            const e = entries(r)?.[n - 1];
            return isRecord(e) ? e[tq.id] : undefined;
          });
        }
      }
      continue;
    }
    emit(q, q.id, t(q.title), (r) => r.answers[q.id]);
  }

  if (allQuestions(survey).some((q) => "correctAnswer" in q && q.correctAnswer !== undefined)) {
    cols.push(
      { name: "quiz_score", label: "Quiz score", type: "number", measure: "scale", get: (r) => r.meta?.quiz?.score ?? null },
      { name: "quiz_percent", label: "Quiz score (%)", type: "number", measure: "scale", get: (r) => r.meta?.quiz?.percent ?? null },
    );
    if (survey.settings?.quiz?.passPercent !== undefined) {
      cols.push({ name: "quiz_passed", label: "Quiz passed", type: "number", measure: "nominal", valueLabels: yesNo("Passed", "Failed"), get: (r) => (r.meta?.quiz?.passed === undefined ? null : r.meta.quiz.passed ? 1 : 0) });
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

/**
 * Text a spreadsheet would read as a formula (= + - @, tab or CR first, also
 * the full-width ＝ ＋ － ＠) gets a leading apostrophe, so a respondent can't
 * plant =HYPERLINK(...) or a DDE payload in a CSV/XLSX export (OWASP CSV
 * injection). Numbers are never changed.
 */
export function safeText(s: string): string {
  return /^[=+\-@\t\r＝＋－＠]/.test(s) ? `'${s}` : s;
}

/** Cell for CSV/XLSX: codes, or value labels when opts.labels is set. Text is formula-safe (safeText). */
export function displayCell(col: Column, r: ExportResponse, labels: boolean): string | number | null {
  const v = col.get(r) ?? null; // a missing field (no language, no completedAt) is an empty cell, not "undefined"
  if (labels && typeof v === "number" && col.valueLabels) {
    const label = col.valueLabels.find((l) => l.value === v)?.label;
    return label === undefined ? v : safeText(label);
  }
  return typeof v === "string" ? safeText(v) : v;
}

export interface CodebookEntry {
  name: string;
  label: string;
  type: Column["type"];
  measure: Measure;
  valueLabels?: { value: number; label: string }[];
}

/** The variables of an export (the same in CSV, XLSX and SAV): name, label, type, measure and value labels. */
export function codebook(survey: Survey, opts: ExportOptions = {}): CodebookEntry[] {
  return buildColumns(survey, opts).map(({ name, label, type, measure, valueLabels }) => ({ name, label, type, measure, ...(valueLabels ? { valueLabels } : {}) }));
}

/** The first rows as they will appear in a CSV/XLSX export (codes or labels), for a preview. */
export function previewRows(survey: Survey, responses: ExportResponse[], opts: ExportOptions = {}): (string | number | null)[][] {
  const cols = buildColumns(survey, opts);
  return responses.map((r) => cols.map((c) => displayCell(c, r, opts.labels ?? false)));
}
