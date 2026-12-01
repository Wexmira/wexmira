/**
 * Print HTML for PDFs: a paper questionnaire (blank, with routing notes for
 * interviewers), one response filled in, and a results report. Pure functions
 * (no browser); pdf.ts prints the HTML with headless Chrome/Edge, which shapes
 * Sinhala and Tamil correctly.
 */
import { allQuestions, choiceInstruction, choiceOptions, defaultLanguage, newContext, pageItems, pipe, rankingInstruction, rankingLimits, text, type AnswerValue, type ChoiceQuestion, type Condition, type Question, type Survey } from "@wexmira/schema";
import type { QuestionAnalysis } from "@wexmira/exports";

export interface PrintOptions {
  language?: string;
  /** "A4" (default) or "Letter". */
  pageSize?: "A4" | "Letter";
  /** Show routing and display conditions as notes (paper / interviewer copies). Default true for blank. */
  routing?: boolean;
  /** Text at the top of each page; default the survey title. */
  header?: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const TOKEN = /\{\{\s*(?:q|var|hidden|quiz)\.[A-Za-z0-9_-]+\s*\}\}/g;

const FONTS = `"Noto Sans", "Segoe UI", "Noto Sans Sinhala", "Iskoola Pota", "Nirmala UI", "Noto Sans Tamil", "Latha", Arial, sans-serif`;

const CSS = (primary: string) => `
@page { margin: 18mm 0; }
* { box-sizing: border-box; }
body { font-family: ${FONTS}; font-size: 10.5pt; color: #1b1f24; margin: 0; padding: 0 16mm; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
h1 { font-size: 18pt; margin: 0 0 4pt; color: ${primary}; }
h2 { font-size: 13pt; margin: 14pt 0 6pt; padding-bottom: 3pt; border-bottom: 1.5pt solid ${primary}; break-after: avoid; }
.intro { color: #444; margin: 0 0 10pt; }
.logo { max-height: 36pt; max-width: 50%; margin-bottom: 8pt; }
.q { margin: 0 0 11pt; break-inside: avoid; }
.q-title { font-weight: 600; margin-bottom: 4pt; }
.q-no { color: ${primary}; margin-right: 4pt; }
.req { color: #c92a2a; }
.desc { color: #555; font-size: 9.5pt; margin: -2pt 0 4pt; }
.note { font-size: 8.5pt; color: #6a4c00; background: #fff9db; border-left: 2pt solid #f59f00; padding: 1pt 5pt; margin: 2pt 0 4pt; display: inline-block; }
.opts { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(150pt, 1fr)); gap: 3pt 10pt; }
.opt { display: flex; gap: 5pt; align-items: baseline; }
.box { display: inline-block; width: 9pt; height: 9pt; border: 0.9pt solid #333; flex: none; position: relative; top: 1pt; }
.box.round { border-radius: 50%; }
.box.on { background: ${primary}; border-color: ${primary}; }
.code { color: #999; font-size: 8pt; }
.lines { border-bottom: 0.7pt solid #999; height: 16pt; }
.answer { border: 0.7pt solid #ced4da; background: #f8f9fa; border-radius: 3pt; padding: 3pt 6pt; min-height: 16pt; white-space: pre-wrap; }
.scale { display: flex; gap: 3pt; flex-wrap: wrap; align-items: center; }
.scale .pt { width: 20pt; height: 18pt; border: 0.8pt solid #333; border-radius: 3pt; display: grid; place-items: center; font-size: 9pt; }
.scale .pt.on { background: ${primary}; color: #fff; border-color: ${primary}; }
.scale .end { font-size: 8.5pt; color: #555; }
table.grid { border-collapse: collapse; width: 100%; font-size: 9.5pt; }
table.grid th, table.grid td { border: 0.6pt solid #ced4da; padding: 3pt 4pt; text-align: center; }
table.grid th:first-child, table.grid td:first-child { text-align: left; }
table.grid thead th { background: #f1f3f5; }
.panel { border: 0.8pt solid #ced4da; border-radius: 4pt; padding: 6pt 8pt; margin-bottom: 10pt; break-inside: avoid; }
.panel-title { font-weight: 600; margin-bottom: 6pt; }
.sig { border: 0.8pt dashed #888; height: 50pt; width: 220pt; display: grid; place-items: center; color: #999; font-size: 8pt; }
.sig img { max-height: 48pt; max-width: 216pt; }
.meta { font-size: 9pt; color: #555; margin-bottom: 8pt; }
.meta td { padding: 1pt 8pt 1pt 0; }
.ending { border: 0.8pt solid #ced4da; padding: 6pt 8pt; margin: 4pt 0; border-radius: 4pt; font-size: 9.5pt; }
.kpis { display: flex; gap: 8pt; margin: 6pt 0 10pt; }
.kpi { border: 0.8pt solid #ced4da; border-radius: 4pt; padding: 6pt 10pt; }
.kpi b { display: block; font-size: 15pt; color: ${primary}; }
.bar { display: grid; grid-template-columns: 38% 1fr 60pt; gap: 6pt; align-items: center; font-size: 9pt; margin: 2pt 0; }
.bar .track { height: 9pt; background: #f1f3f5; border-radius: 2pt; position: relative; }
.bar .fill { position: absolute; left: 0; top: 0; bottom: 0; background: ${primary}; border-radius: 2pt; }
.bar .num { text-align: right; color: #444; }
.small { font-size: 8.5pt; color: #666; }
.words span { margin-right: 6pt; white-space: nowrap; }
`;

function doc(title: string, body: string, lang: string, primary: string): string {
  return `<!doctype html><html lang="${esc(lang)}"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${CSS(primary)}</style></head><body>${body}</body></html>`;
}

function conditionWords(c: Condition, s: Survey, lang: string): string {
  if ("all" in c) return c.all.map((x) => conditionWords(x, s, lang)).join(" and ");
  if ("any" in c) return c.any.map((x) => conditionWords(x, s, lang)).join(" or ");
  if ("not" in c) return `not (${conditionWords(c.not, s, lang)})`;
  if ("expr" in c) return c.expr;
  const OPS: Record<string, string> = { equals: "is", notEquals: "is not", gt: ">", gte: "≥", lt: "<", lte: "≤", between: "is between", contains: "contains", notContains: "does not contain", includesAny: "includes any of", includesAll: "includes all of", includesNone: "includes none of", answered: "is answered", notAnswered: "is not answered" };
  const subject = "question" in c ? c.question : "variable" in c ? `var.${c.variable}` : `hidden.${c.hidden}`;
  const q = "question" in c ? allQuestions(s).find((x) => x.id === c.question) : undefined;
  const label = (v: unknown) => {
    const o = q && "options" in q ? (q.options as { id: string; label: Parameters<typeof text>[0] }[]).find((x) => x.id === v) : undefined;
    return o ? `“${text(o.label, lang)}”` : String(v);
  };
  const v = c.value === undefined ? "" : Array.isArray(c.value) ? ` ${c.value.map(label).join(", ")}` : ` ${label(c.value)}`;
  return `${subject}${"row" in c && c.row ? `.${c.row}` : ""} ${OPS[c.op] ?? c.op}${v}`;
}

const isObj = (v: unknown): v is Record<string, AnswerValue> => !!v && typeof v === "object" && !Array.isArray(v);

/** One question on paper; with `value`, the respondent's answer is marked. */
function questionHtml(s: Survey, q: Question, lang: string, n: number | null, routing: boolean, filled: boolean, value: AnswerValue | undefined, other?: string): string {
  const T = (v: Parameters<typeof text>[0]) => esc(text(v, lang, defaultLanguage(s)));
  const title = "title" in q && q.title !== undefined ? T(q.title) : "";
  const req = "required" in q && q.required ? ' <span class="req">*</span>' : "";
  const desc = "description" in q && q.description ? `<div class="desc">${T(q.description)}</div>` : "";
  const notes: string[] = [];
  if (routing && "showIf" in q && q.showIf) notes.push(`Ask only if ${esc(conditionWords(q.showIf, s, lang))}`);
  // Multi-select limits follow minSelect/maxSelect (e.g. "Choose up to 3"), not a fixed text.
  if ((q.type === "multiple_choice" || q.type === "tagbox" || (q.type === "image_picker" && q.multiple)) && !filled) {
    const of = choiceOptions(s, q as ChoiceQuestion).length + ("allowOther" in q && q.allowOther ? 1 : 0);
    const limit = choiceInstruction(lang, q.minSelect, q.maxSelect, of);
    if (limit) notes.push(esc(limit));
    else if (routing && q.type === "multiple_choice") notes.push("Tick all that apply");
  }
  const head = `<div class="q-title">${n !== null ? `<span class="q-no">${n}.</span>` : ""}${title}${req}</div>${desc}${notes.map((x) => `<div class="note">${x}</div>`).join("")}`;
  let body = "";
  const box = (on: boolean, round: boolean) => `<span class="box${round ? " round" : ""}${on ? " on" : ""}"></span>`;
  switch (q.type) {
    case "single_choice":
    case "multiple_choice":
    case "dropdown":
    case "tagbox":
    case "image_picker": {
      const multi = q.type === "multiple_choice" || q.type === "tagbox" || (q.type === "image_picker" && q.multiple);
      const picked = Array.isArray(value) ? value.map(String) : value === undefined ? [] : [String(value)];
      const opts = choiceOptions(s, q as ChoiceQuestion);
      const items = opts.map((o, i) => `<li class="opt">${box(picked.includes(o.id), !multi)}<span>${T(o.label)}</span>${!filled ? ` <span class="code">${esc(String(o.value ?? i + 1))}</span>` : ""}</li>`);
      if ("allowOther" in q && q.allowOther) items.push(`<li class="opt">${box(picked.includes("other"), !multi)}<span>${T("otherLabel" in q ? q.otherLabel : undefined) || "Other"}: ${filled && other ? `<b>${esc(other)}</b>` : "________________"}</span></li>`);
      body = `<ul class="opts">${items.join("")}</ul>`;
      break;
    }
    case "boolean": {
      body = `<ul class="opts">${[true, false].map((b) => `<li class="opt">${box(value === b, true)}<span>${b ? T(q.trueLabel) || "Yes" : T(q.falseLabel) || "No"}</span></li>`).join("")}</ul>`;
      break;
    }
    case "rating":
    case "nps":
    case "csat":
    case "ces": {
      const [lo, hi] = q.type === "nps" ? [0, 10] : q.type === "rating" ? [q.min ?? 1, q.max ?? 5] : [1, q.scale ?? (q.type === "csat" ? 5 : 7)];
      const pts = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((p) => `<span class="pt${value === p ? " on" : ""}">${p}</span>`).join("");
      const minL = T(q.minLabel) || (q.type === "nps" ? "Not at all likely" : "");
      const maxL = T(q.maxLabel) || (q.type === "nps" ? "Extremely likely" : "");
      body = `<div class="scale">${minL ? `<span class="end">${minL}</span>` : ""}${pts}${maxL ? `<span class="end">${maxL}</span>` : ""}</div>`;
      break;
    }
    case "slider": {
      const v = Array.isArray(value) ? value.join(" – ") : value;
      body = filled ? `<div class="answer">${esc(String(v ?? ""))}</div>` : `<div class="scale"><span class="end">${q.min ?? 0}</span><span style="flex:1;border-bottom:0.8pt solid #333;min-width:200pt"></span><span class="end">${q.max ?? 100}</span></div><div class="small">Write a number${q.range ? " range (from – to)" : ""}: ____________</div>`;
      break;
    }
    case "ranking": {
      const order = Array.isArray(value) ? value.map(String) : [];
      const opts = choiceOptions(s, q as ChoiceQuestion);
      // The instruction follows the question's "rank how many" setting (all items, or top N).
      const hint = esc(rankingInstruction(lang, rankingLimits(q, opts.length)));
      // Filled: ranked items first in rank order, then the unranked ones (top-N) without a number.
      const shown = filled ? [...order.map((id) => opts.find((o) => o.id === id)).filter((o) => !!o), ...opts.filter((o) => !order.includes(o.id))] : opts;
      body = `${!filled ? `<div class="small">${hint}</div>` : ""}<ul class="opts">${shown.map((o) => `<li class="opt"><span class="pt" style="width:18pt;height:14pt;border:0.8pt solid #333;display:inline-grid;place-items:center;font-size:8pt">${order.includes(o.id) ? order.indexOf(o.id) + 1 : ""}</span><span>${T(o.label)}</span></li>`).join("")}</ul>`;
      break;
    }
    case "open_text":
      body = filled ? `<div class="answer">${esc(value === undefined ? "" : String(value))}</div>` : q.multiline ? '<div class="lines"></div><div class="lines"></div><div class="lines"></div>' : '<div class="lines"></div>';
      break;
    case "date":
      body = filled ? `<div class="answer">${esc(String(value ?? ""))}</div>` : '<div class="small">Day ___ / Month ___ / Year _______</div>';
      break;
    case "multiple_text": {
      const cur = isObj(value) ? value : {};
      body = q.items.map((it) => `<div class="opt" style="margin:3pt 0"><span style="min-width:110pt">${T(it.label)}</span>${filled ? `<span class="answer" style="flex:1">${esc(String(cur[it.id] ?? ""))}</span>` : '<span class="lines" style="flex:1"></span>'}</div>`).join("");
      break;
    }
    case "matrix": {
      const cur = isObj(value) ? value : {};
      body = `<table class="grid"><thead><tr><th></th>${q.columns.map((c) => `<th>${T(c.label)}</th>`).join("")}</tr></thead><tbody>${q.rows
        .map((r) => {
          const v = cur[r.id];
          const on = (c: string) => (Array.isArray(v) ? v.map(String).includes(c) : v === c);
          return `<tr><td>${T(r.label)}</td>${q.columns.map((c) => `<td>${box(on(c.id), !q.multiple)}</td>`).join("")}</tr>`;
        })
        .join("")}</tbody></table>`;
      break;
    }
    case "matrix_dropdown":
    case "matrix_dynamic": {
      const opts = (c: (typeof q.columns)[number]) => c.options ?? q.cellOptions ?? [];
      const cell = (c: (typeof q.columns)[number], v: AnswerValue | undefined) => {
        if (!filled) return "";
        if (v === undefined) return "";
        const label = (id: unknown) => T(opts(c).find((o) => o.id === id)?.label) || esc(String(id));
        return Array.isArray(v) ? v.map(label).join(", ") : typeof v === "boolean" ? (v ? "✓" : "✗") : label(v);
      };
      const colHead = q.columns.map((c) => `<th>${T(c.label)}${!filled && opts(c).length && ["dropdown", "single_choice", "multiple_choice"].includes(c.cellType) ? `<div class="small">${opts(c).map((o) => T(o.label)).join(" / ")}</div>` : ""}</th>`).join("");
      const rows =
        q.type === "matrix_dropdown"
          ? q.rows.map((r) => ({ label: T(r.label), cells: isObj(value) && isObj(value[r.id]) ? (value[r.id] as Record<string, AnswerValue>) : {} }))
          : (filled && Array.isArray(value) ? (value.filter(isObj) as Record<string, AnswerValue>[]) : Array.from({ length: Math.max(3, q.minRows ?? 0) }, () => ({}) as Record<string, AnswerValue>)).map((cells, i) => ({ label: String(i + 1), cells }));
      body = `<table class="grid"><thead><tr><th></th>${colHead}</tr></thead><tbody>${rows.map((r) => `<tr><td>${r.label}</td>${q.columns.map((c) => `<td style="height:16pt">${cell(c, r.cells[c.id])}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
      break;
    }
    case "dynamic_panel": {
      const entries = filled && Array.isArray(value) ? (value.filter(isObj) as Record<string, AnswerValue>[]) : Array.from({ length: Math.max(2, q.minPanels ?? 0) }, () => ({}) as Record<string, AnswerValue>);
      body = entries
        .map((e, i) => {
          const t = q.panelTitle ? T(q.panelTitle).replace(/\{\{\s*panel\.index\s*\}\}/g, String(i + 1)) : `Entry ${i + 1}`;
          return `<div class="panel"><div class="panel-title">${t}</div>${(q.template as Question[]).map((tq) => questionHtml(s, tq, lang, null, routing, filled, e[tq.id])).join("")}</div>`;
        })
        .join("");
      break;
    }
    case "signature":
      body = `<div class="sig">${filled && typeof value === "string" && value.startsWith("data:image/") ? `<img src="${esc(value)}" alt="signature">` : "Sign here"}</div>`;
      break;
    case "file_upload":
      body = `<div class="small">${filled ? `${Array.isArray(value) ? value.length : 0} file(s) uploaded` : "(Attach the files separately.)"}</div>`;
      break;
    case "expression":
      body = filled ? `<div class="answer">${esc(String(value ?? ""))}</div>` : '<div class="small">(Calculated)</div>';
      break;
    case "image":
      return `<div class="q"><img src="${esc(q.imageUrl)}" alt="${T(q.alt)}" style="max-width:${Math.min(q.width ?? 400, 480)}pt;max-height:200pt"></div>`;
    case "statement":
      return `<div class="q"><div class="q-title">${title}</div>${desc}</div>`;
    case "panel":
      return `<div class="panel">${title ? `<div class="panel-title">${title}</div>` : ""}${desc}${notes.map((x) => `<div class="note">${x}</div>`).join("")}${q.questions.map((c) => questionHtml(s, c as Question, lang, null, routing, filled, undefined)).join("")}</div>`;
  }
  return `<div class="q">${head}${body}</div>`;
}

function routingNotes(s: Survey, pageId: string, lang: string): string {
  const p = s.pages.find((x) => x.id === pageId)!;
  return (p.logic ?? [])
    .map((r) => {
      const acts = r.then
        .map((a) => (a.type === "jumpTo" ? `go to ${esc(text(s.pages.find((x) => x.id === a.page)?.title, lang) || a.page)}` : a.type === "end" ? `end the interview${a.ending ? ` (${esc(a.ending)})` : ""}` : a.type === "setVariable" ? `set ${esc(a.variable)}` : `pre-fill ${esc(a.question)}`))
        .join(", ");
      return `<div class="note">If ${esc(conditionWords(r.if, s, lang))} → ${acts}</div>`;
    })
    .join("");
}

/** A paper questionnaire: every page and question, codes, and (by default) routing notes for interviewers. */
export function surveyHtml(s: Survey, opts: PrintOptions = {}): string {
  const lang = opts.language ?? defaultLanguage(s);
  const routing = opts.routing ?? true;
  const T = (v: Parameters<typeof text>[0]) => esc(text(v, lang, defaultLanguage(s)));
  let n = 0;
  const numbered = s.settings?.showQuestionNumbers !== false;
  const pages = s.pages
    .map((p, i) => {
      const qs = p.questions
        .map((q) => {
          if (q.type === "panel") return questionHtml(s, q, lang, null, routing, false, undefined).replace(/<div class="q-title">/g, () => `<div class="q-title">${numbered ? `<span class="q-no">${++n}.</span>` : ""}`);
          const answerable = !["statement", "image", "expression"].includes(q.type);
          return questionHtml(s, q, lang, answerable && numbered ? ++n : null, routing, false, undefined);
        })
        .join("");
      const cond = routing && p.showIf ? `<div class="note">Ask this section only if ${esc(conditionWords(p.showIf, s, lang))}</div>` : "";
      return `<h2>${T(p.title) || `Section ${i + 1}`}</h2>${p.description ? `<p class="desc">${T(p.description)}</p>` : ""}${cond}${qs}${routing ? routingNotes(s, p.id, lang) : ""}`;
    })
    .join("");
  const logo = s.theme?.logoUrl ? `<img class="logo" src="${esc(s.theme.logoUrl)}" alt="${esc(s.theme.logoAlt ?? "")}">` : "";
  const welcome = s.welcome ? `<p class="intro">${T(s.welcome.message) || T(s.welcome.title)}</p>` : s.description ? `<p class="intro">${T(s.description)}</p>` : "";
  const endings = (s.endings ?? []).filter((e) => (e.kind ?? "complete") === "complete").map((e) => `<div class="ending"><b>${T(e.title)}</b>${e.message ? `<br>${T(e.message)}` : ""}</div>`).join("");
  // Piped answers aren't known on paper: a blank to fill in.
  return doc(text(s.title, lang), `${logo}<h1>${T(s.title)}</h1>${welcome}${pages}${endings}`.replace(TOKEN, "……"), lang, s.theme?.primaryColor ?? "#3b5bdb");
}

export interface PrintResponse {
  id: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
  language: string | null;
  answers: Record<string, unknown>;
  otherText?: Record<string, string>;
  hidden?: Record<string, string>;
  ending?: string | null;
}

/** One response as a filled-in questionnaire: only the questions it reached, with the answers marked. */
export function responseHtml(s: Survey, r: PrintResponse, opts: PrintOptions = {}): string {
  const lang = opts.language ?? r.language ?? defaultLanguage(s);
  const T = (v: Parameters<typeof text>[0]) => esc(text(v, lang, defaultLanguage(s)));
  const answers = r.answers as Record<string, AnswerValue>;
  let n = 0;
  const pages = s.pages
    .map((p, i) => {
      const items = pageItems(p).filter(({ q }) => q.id in answers || q.type === "statement");
      if (!items.some(({ q }) => q.id in answers)) return "";
      const qs = items.map(({ q }) => questionHtml(s, q, lang, ++n, false, true, answers[q.id], r.otherText?.[q.id])).join("");
      return `<h2>${T(p.title) || `Section ${i + 1}`}</h2>${qs}`;
    })
    .join("");
  const hidden = Object.entries(r.hidden ?? {}).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("");
  const meta = `<table class="meta"><tr><td>Response</td><td>${esc(r.id)}</td></tr><tr><td>Status</td><td>${esc(r.status)}${r.ending ? ` (${esc(r.ending)})` : ""}</td></tr><tr><td>Started</td><td>${esc(r.startedAt)}</td></tr><tr><td>Completed</td><td>${esc(r.completedAt ?? "–")}</td></tr>${hidden}</table>`;
  // Piping shows what this respondent saw (values escaped like every answer).
  const ctx = newContext(s, { answers, hidden: r.hidden ?? {}, language: lang });
  const body = `<h1>${T(s.title)}</h1>${meta}${pages || '<p class="small">No answers.</p>'}`.replace(TOKEN, (m) => esc(pipe(s, m, ctx)));
  return doc(`${text(s.title, lang)} – ${r.id}`, body, lang, s.theme?.primaryColor ?? "#3b5bdb");
}

/** A results report: KPIs and, per question, bars with % (and NPS / CSAT / means), matrices as tables, top words. */
export function resultsHtml(s: Survey, a: { base: number; total: number; questions: QuestionAnalysis[] }, opts: PrintOptions & { filters?: Condition[]; counts?: Record<string, number> } = {}): string {
  const lang = opts.language ?? defaultLanguage(s);
  const T = (v: Parameters<typeof text>[0]) => esc(text(v, lang, defaultLanguage(s)));
  const bar = (label: string, pct: number, num: string) => `<div class="bar"><span>${esc(label)}</span><span class="track"><span class="fill" style="width:${Math.max(0, Math.min(100, pct))}%"></span></span><span class="num">${num}</span></div>`;
  const qs = a.questions
    .map((q) => {
      let body = "";
      if (q.nps) body += `<div class="kpis"><div class="kpi">NPS<b>${q.nps.value ?? "–"}</b><span class="small">${q.nps.ci ? `95% CI ${q.nps.ci[0]} to ${q.nps.ci[1]}` : ""}</span></div><div class="kpi">Promoters<b>${q.nps.promoters}%</b></div><div class="kpi">Passives<b>${q.nps.passives}%</b></div><div class="kpi">Detractors<b>${q.nps.detractors}%</b></div></div>`;
      if (q.csat) body += `<div class="kpis"><div class="kpi">CSAT<b>${q.csat.value ?? "–"}%</b><span class="small">${q.csat.ci ? `95% CI ${q.csat.ci[0]}–${q.csat.ci[1]}` : ""}</span></div></div>`;
      if (q.numeric?.mean != null && !q.nps) body += `<p class="small">Mean ${q.numeric.mean}${q.numeric.ci ? ` (95% CI ${q.numeric.ci[0]}–${q.numeric.ci[1]})` : ""} · median ${q.numeric.median} · n ${q.numeric.n}</p>`;
      if (q.ranking) body += rankingTable(q.ranking);
      else if (q.counts) body += q.counts.map((c) => bar(c.label, c.percent, `${c.percent}% (${c.count})`)).join("");
      if (q.matrix)
        body += `<table class="grid"><thead><tr><th></th>${q.matrix.columns.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr></thead><tbody>${q.matrix.rows
          .map((r) => {
            const tot = q.matrix!.columns.reduce((x, c) => x + (r.counts[c.id] ?? 0), 0) || 1;
            return `<tr><td>${esc(r.label)}</td>${q.matrix!.columns.map((c) => `<td>${Math.round(((r.counts[c.id] ?? 0) / tot) * 100)}%</td>`).join("")}</tr>`;
          })
          .join("")}</tbody></table>`;
      if (q.words?.length) body += `<p class="words small">${q.words.slice(0, 25).map((w) => `<span>${esc(w.word)} (${w.count})</span>`).join("")}</p>`;
      if (q.texts?.length) body += `<ul class="small">${q.texts.slice(0, 8).map((t) => `<li>${esc(t.text)}</li>`).join("")}</ul>`;
      return `<div class="q"><div class="q-title">${esc(q.title || q.id)} <span class="code">${esc(q.id)} · n=${q.answered}</span></div>${body || '<p class="small">No answers.</p>'}</div>`;
    })
    .join("");
  const filters = opts.filters?.length ? `<p class="small">Filtered: ${opts.filters.map((f) => esc(conditionWords(f, s, lang))).join("; ")}</p>` : "";
  const kpis = opts.counts ? `<div class="kpis">${Object.entries(opts.counts).map(([k, v]) => `<div class="kpi">${esc(k.replace("_", " "))}<b>${v}</b></div>`).join("")}</div>` : "";
  return doc(`${text(s.title, lang)} – results`, `<h1>${T(s.title)}</h1><p class="meta">Results report · base ${a.base} of ${a.total} responses · ${new Date().toISOString().slice(0, 10)}</p>${filters}${kpis}${qs}`, lang, s.theme?.primaryColor ?? "#3b5bdb");
}

/** Ranking results: items by score with mean rank and how many put them at each position (top N, or every rank up to 10). */
function rankingTable(r: NonNullable<QuestionAnalysis["ranking"]>): string {
  const cols = Math.min(r.positions, 10);
  const head = Array.from({ length: cols }, (_, i) => `<th>#${i + 1}</th>`).join("");
  const rows = [...r.items]
    .sort((a, b) => b.score - a.score)
    .map((it) => `<tr><td>${esc(it.label)}</td><td>${it.score}</td><td>${it.meanRank ?? "–"}</td><td>${it.ranked}</td>${it.byPosition.slice(0, cols).map((n) => `<td>${n}</td>`).join("")}</tr>`)
    .join("");
  const what = r.mode === "top" ? `Top ${r.positions} ranking` : `Full ranking of ${r.positions} items`;
  return `<p class="small">${what}. Score: rank 1 earns ${r.positions} points, unranked 0, averaged over respondents.</p><table class="grid"><thead><tr><th>Item</th><th>Score</th><th>Mean rank</th><th>Ranked by</th>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}
