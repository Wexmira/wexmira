/**
 * Results summary per question: counts per option, scale distributions with
 * mean (plus NPS / CSAT / CES scores), matrix row-by-column counts and text
 * samples. Used by the MCP tool response_stats and the web UI's results page.
 */
import { allQuestions, choiceOptions, defaultLanguage, isAnswerable, staticText, text, type ChoiceQuestion, type Question, type Survey } from "@wexmira/schema";
import type { ExportResponse } from "./columns.js";

export interface CountRow {
  id: string;
  label: string;
  count: number;
}

export interface QuestionStats {
  id: string;
  type: Question["type"];
  title: string;
  /** Responses that answered this question. */
  answered: number;
  kind: "choice" | "scale" | "matrix" | "text" | "other";
  /** choice: one row per option (multiple choice: respondents who picked it). scale: one row per scale point. */
  counts?: CountRow[];
  mean?: number | null;
  /** nps: % promoters - % detractors; csat: % top-two-box (top box on a 3 scale); ces: the mean. */
  score?: { name: "NPS" | "CSAT" | "CES"; value: number | null; detail?: Record<string, number> };
  matrix?: { columns: { id: string; label: string }[]; rows: { id: string; label: string; counts: Record<string, number> }[] };
  /** text: up to `samples` latest answers. */
  samples?: string[];
}

const CHOICE = new Set(["single_choice", "multiple_choice", "dropdown", "tagbox", "image_picker", "ranking"]);
const empty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);
const round = (n: number) => Math.round(n * 100) / 100;

function scalePoints(q: Question): number[] | null {
  if (q.type === "nps") return Array.from({ length: 11 }, (_, i) => i);
  if (q.type === "rating") return Array.from({ length: (q.max ?? 5) - (q.min ?? 1) + 1 }, (_, i) => i + (q.min ?? 1));
  if (q.type === "csat") return Array.from({ length: q.scale ?? 5 }, (_, i) => i + 1);
  if (q.type === "ces") return Array.from({ length: q.scale ?? 7 }, (_, i) => i + 1);
  return null;
}

export function summarize(survey: Survey, responses: ExportResponse[], opts: { language?: string; samples?: number } = {}): QuestionStats[] {
  const lang = opts.language ?? defaultLanguage(survey);
  const maxSamples = opts.samples ?? 5;
  const out: QuestionStats[] = [];
  for (const q of allQuestions(survey)) {
    if (!isAnswerable(q)) continue;
    const values = responses.map((r) => r.answers[q.id]).filter((v) => !empty(v));
    const base = { id: q.id, type: q.type, title: staticText(text("title" in q ? q.title : undefined, lang)), answered: values.length };

    if (CHOICE.has(q.type) || q.type === "boolean") {
      const options: { id: string; label: string }[] =
        q.type === "boolean"
          ? [
              { id: "true", label: text(q.trueLabel, lang) || "Yes" },
              { id: "false", label: text(q.falseLabel, lang) || "No" },
            ]
          : choiceOptions(survey, q as ChoiceQuestion).map((o) => ({ id: o.id, label: staticText(text(o.label, lang)) }));
      if ("allowOther" in q && q.allowOther) options.push({ id: "other", label: text(q.otherLabel, lang) || "Other" });
      const counts = new Map(options.map((o) => [o.id, 0]));
      for (const v of values) {
        // Ranking counts who ranked the option first.
        const picked = q.type === "ranking" ? [String((v as unknown[])[0])] : Array.isArray(v) ? v.map(String) : [String(v)];
        for (const id of picked) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      out.push({ ...base, kind: "choice", counts: [...counts].map(([id, count]) => ({ id, label: options.find((o) => o.id === id)?.label ?? id, count })) });
      continue;
    }

    const points = scalePoints(q);
    const numeric = q.type === "slider" || (q.type === "open_text" && q.inputType === "number");
    if (points || numeric) {
      const nums = values.map(Number).filter((n) => Number.isFinite(n));
      const mean = nums.length ? round(nums.reduce((a, b) => a + b, 0) / nums.length) : null;
      const s: QuestionStats = { ...base, kind: "scale", mean };
      if (points) s.counts = points.map((p) => ({ id: String(p), label: String(p), count: nums.filter((n) => n === p).length }));
      const pct = (n: number) => (nums.length ? round((n / nums.length) * 100) : 0);
      if (q.type === "nps") {
        const promoters = pct(nums.filter((n) => n >= 9).length);
        const detractors = pct(nums.filter((n) => n <= 6).length);
        s.score = { name: "NPS", value: nums.length ? round(promoters - detractors) : null, detail: { promoters, passives: round(100 - promoters - detractors), detractors } };
      } else if (q.type === "csat") {
        const top = (q.scale ?? 5) === 3 ? 3 : 4;
        s.score = { name: "CSAT", value: nums.length ? pct(nums.filter((n) => n >= top).length) : null };
      } else if (q.type === "ces") {
        s.score = { name: "CES", value: mean };
      }
      out.push(s);
      continue;
    }

    if (q.type === "matrix") {
      const columns = q.columns.map((c) => ({ id: c.id, label: text(c.label, lang) }));
      const rows = q.rows.map((r) => {
        const counts: Record<string, number> = Object.fromEntries(columns.map((c) => [c.id, 0]));
        for (const v of values) {
          const cell = (v as Record<string, unknown>)[r.id];
          for (const c of Array.isArray(cell) ? cell : cell === undefined ? [] : [cell]) counts[String(c)] = (counts[String(c)] ?? 0) + 1;
        }
        return { id: r.id, label: text(r.label, lang), counts };
      });
      out.push({ ...base, kind: "matrix", matrix: { columns, rows } });
      continue;
    }

    if (q.type === "open_text" || q.type === "date") {
      out.push({ ...base, kind: "text", samples: values.slice(-maxSamples).reverse().map(String) });
      continue;
    }
    out.push({ ...base, kind: "other" });
  }
  return out;
}
