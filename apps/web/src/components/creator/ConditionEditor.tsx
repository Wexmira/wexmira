/**
 * Visual condition builder (the Creator's logic editor): question, variable or
 * hidden-field comparisons, "all" / "any" groups, "not" and free expressions.
 * It edits the same Condition JSON as the MCP tools (set_display_condition,
 * add_logic_rule, set_quota), so a rule built here reads the same to an agent.
 */
import type { Condition, Question, Survey } from "@wexmira/schema";
import { allQuestions } from "@wexmira/schema";
import { conditionText, lt } from "../../util";

type Leaf = Extract<Condition, { op: string }>;
type Op = Leaf["op"];

const OP_LABELS: [Op, string][] = [
  ["equals", "is"],
  ["notEquals", "is not"],
  ["gt", ">"],
  ["gte", "≥"],
  ["lt", "<"],
  ["lte", "≤"],
  ["between", "is between"],
  ["contains", "contains"],
  ["notContains", "does not contain"],
  ["includesAny", "includes any of"],
  ["includesAll", "includes all of"],
  ["includesNone", "includes none of"],
  ["answered", "is answered"],
  ["notAnswered", "is not answered"],
];

const MULTI = new Set(["multiple_choice", "tagbox", "ranking"]);
const NUMERIC = new Set(["rating", "nps", "csat", "ces", "slider", "expression"]);

/** The operators that make sense for a question type. */
export function opsFor(q: Question | undefined): Op[] {
  if (!q) return OP_LABELS.map(([o]) => o);
  if (MULTI.has(q.type) || (q.type === "image_picker" && q.multiple)) return ["includesAny", "includesAll", "includesNone", "answered", "notAnswered"];
  if (["single_choice", "dropdown", "image_picker", "boolean", "matrix"].includes(q.type)) return ["equals", "notEquals", "includesAny", "answered", "notAnswered"];
  if (NUMERIC.has(q.type) || (q.type === "open_text" && q.inputType === "number")) return ["equals", "notEquals", "gt", "gte", "lt", "lte", "between", "answered", "notAnswered"];
  if (q.type === "date") return ["equals", "notEquals", "gt", "gte", "lt", "lte", "between", "answered", "notAnswered"];
  if (q.type === "open_text") return ["equals", "notEquals", "contains", "notContains", "answered", "notAnswered"];
  return ["answered", "notAnswered"];
}

/** Choices a value can be picked from: options, boolean, matrix columns, scale points. */
function choicesFor(q: Question | undefined, lang: string): { id: string | number | boolean; label: string }[] | null {
  if (!q) return null;
  if ("options" in q && Array.isArray(q.options)) return [...q.options.map((o) => ({ id: o.id, label: lt(o.label, lang) || o.id })), ...("allowOther" in q && q.allowOther ? [{ id: "other", label: "Other" }] : [])];
  if (q.type === "boolean") return [{ id: true, label: lt(q.trueLabel, lang) || "Yes" }, { id: false, label: lt(q.falseLabel, lang) || "No" }];
  if (q.type === "matrix") return q.columns.map((c) => ({ id: c.id, label: lt(c.label, lang) || c.id }));
  if (q.type === "nps") return Array.from({ length: 11 }, (_, i) => ({ id: i, label: String(i) }));
  if (q.type === "rating") return Array.from({ length: (q.max ?? 5) - (q.min ?? 1) + 1 }, (_, i) => ({ id: i + (q.min ?? 1), label: String(i + (q.min ?? 1)) }));
  if (q.type === "csat" || q.type === "ces") return Array.from({ length: q.scale ?? (q.type === "csat" ? 5 : 7) }, (_, i) => ({ id: i + 1, label: String(i + 1) }));
  return null;
}

const isGroup = (c: Condition): c is { all: Condition[] } | { any: Condition[] } => "all" in c || "any" in c;

export function ConditionEditor({
  value,
  onChange,
  survey,
  lang,
  label,
  exclude,
}: {
  value: Condition | undefined;
  onChange: (c: Condition | null) => void;
  survey: Survey;
  lang: string;
  label: string;
  /** A question can't depend on itself. */
  exclude?: string;
}) {
  if (!value)
    return (
      <div className="cond-empty">
        <span className="muted small">Always</span>
        <button type="button" className="ghost small" aria-label={`Add condition: ${label}`} onClick={() => onChange(firstLeaf(survey, exclude))}>
          + Add condition
        </button>
      </div>
    );
  return (
    <div className="cond" aria-label={label}>
      <Node c={value} onChange={(c) => onChange(c)} onRemove={() => onChange(null)} survey={survey} lang={lang} exclude={exclude} depth={0} />
      <p className="small muted cond-text" title="The same condition as JSON tools see it">
        = <code>{conditionText(value)}</code>
      </p>
    </div>
  );
}

function firstLeaf(survey: Survey, exclude?: string): Condition {
  const q = allQuestions(survey).find((x) => x.id !== exclude && !["statement", "image", "panel"].includes(x.type));
  return q ? { question: q.id, op: opsFor(q)[0]! === "includesAny" && !MULTI.has(q.type) ? "equals" : opsFor(q)[0]! } : { expr: "true" };
}

function Node({ c, onChange, onRemove, survey, lang, exclude, depth }: { c: Condition; onChange: (c: Condition) => void; onRemove: () => void; survey: Survey; lang: string; exclude?: string; depth: number }) {
  if (isGroup(c)) {
    const kind = "all" in c ? "all" : "any";
    const items = "all" in c ? c.all : c.any;
    const set = (next: Condition[]) => (next.length === 0 ? onRemove() : next.length === 1 && depth > 0 ? onChange(next[0]!) : onChange(kind === "all" ? { all: next } : { any: next }));
    return (
      <div className={`cond-group cond-${kind}`}>
        <div className="row small">
          <select aria-label="Group match" value={kind} onChange={(e) => onChange(e.target.value === "all" ? { all: items } : { any: items })}>
            <option value="all">All of these (and)</option>
            <option value="any">Any of these (or)</option>
          </select>
          <span className="spacer" />
          <button type="button" className="ghost tiny danger" aria-label="Remove group" onClick={onRemove}>
            ×
          </button>
        </div>
        {items.map((x, i) => (
          <Node key={i} c={x} depth={depth + 1} survey={survey} lang={lang} exclude={exclude} onChange={(n) => set(items.map((y, j) => (j === i ? n : y)))} onRemove={() => set(items.filter((_, j) => j !== i))} />
        ))}
        <button type="button" className="ghost small" onClick={() => set([...items, firstLeaf(survey, exclude)])}>
          + Add rule
        </button>
      </div>
    );
  }
  if ("not" in c)
    return (
      <div className="cond-group cond-not">
        <div className="row small">
          <b>Not</b>
          <span className="spacer" />
          <button type="button" className="ghost tiny" onClick={() => onChange(c.not)}>
            remove “not”
          </button>
        </div>
        <Node c={c.not} depth={depth + 1} survey={survey} lang={lang} exclude={exclude} onChange={(n) => onChange({ not: n })} onRemove={onRemove} />
      </div>
    );
  return (
    <div className="cond-leaf-row">
      <LeafEditor c={c} onChange={onChange} survey={survey} lang={lang} exclude={exclude} />
      <span className="row">
        <button type="button" className="ghost tiny" title="Combine with another rule" aria-label="Combine with and" onClick={() => onChange({ all: [c, firstLeaf(survey, exclude)] })}>
          and
        </button>
        <button type="button" className="ghost tiny" aria-label="Combine with or" onClick={() => onChange({ any: [c, firstLeaf(survey, exclude)] })}>
          or
        </button>
        <button type="button" className="ghost tiny" aria-label="Negate" onClick={() => onChange({ not: c })}>
          not
        </button>
        <button type="button" className="ghost tiny danger" aria-label="Remove rule" onClick={onRemove}>
          ×
        </button>
      </span>
    </div>
  );
}

function LeafEditor({ c, onChange, survey, lang, exclude }: { c: Exclude<Condition, { all: unknown } | { any: unknown } | { not: unknown }>; onChange: (c: Condition) => void; survey: Survey; lang: string; exclude?: string }) {
  const questions = allQuestions(survey).filter((q) => q.id !== exclude && !["statement", "image", "panel"].includes(q.type));
  const subject = "question" in c ? `q:${c.question}` : "variable" in c ? `v:${c.variable}` : "hidden" in c ? `h:${c.hidden}` : "expr";
  const setSubject = (v: string) => {
    if (v === "expr") return onChange({ expr: "expr" in c ? c.expr : conditionText(c as Condition).replace(/^(\w+) /, "{q.$1} ") || "true" });
    const [k, id] = [v.slice(0, 1), v.slice(2)];
    if (k === "q") {
      const q = questions.find((x) => x.id === id);
      return onChange({ question: id, op: opsFor(q).includes("equals") ? "equals" : opsFor(q)[0]! });
    }
    return onChange(k === "v" ? { variable: id, op: "equals" } : { hidden: id, op: "equals" });
  };
  if ("expr" in c)
    return (
      <span className="row grow">
        <SubjectSelect value={subject} onChange={setSubject} questions={questions} survey={survey} lang={lang} />
        <input className="mono grow" aria-label="Expression" value={c.expr} onChange={(e) => onChange({ expr: e.target.value || "true" })} placeholder="{q.age} >= 18" />
      </span>
    );
  const leaf = c as Leaf;
  const q = "question" in leaf ? questions.find((x) => x.id === leaf.question) : undefined;
  const ops = opsFor(q);
  const needsValue = leaf.op !== "answered" && leaf.op !== "notAnswered";
  const set = (patch: Partial<Leaf>) => {
    const next = { ...leaf, ...patch } as Record<string, unknown>;
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    onChange(next as Condition);
  };
  return (
    <span className="row grow wrap">
      <SubjectSelect value={subject} onChange={setSubject} questions={questions} survey={survey} lang={lang} />
      {q?.type === "matrix" && "question" in leaf && (
        <select aria-label="Matrix row" value={leaf.row ?? ""} onChange={(e) => set({ row: e.target.value || undefined } as Partial<Leaf>)}>
          <option value="">(any row)</option>
          {q.rows.map((r) => (
            <option key={r.id} value={r.id}>
              {lt(r.label, lang) || r.id}
            </option>
          ))}
        </select>
      )}
      <select aria-label="Operator" value={leaf.op} onChange={(e) => set({ op: e.target.value as Op, ...(["answered", "notAnswered"].includes(e.target.value) ? { value: undefined } : {}) })}>
        {OP_LABELS.filter(([o]) => ops.includes(o) || o === leaf.op).map(([o, l]) => (
          <option key={o} value={o}>
            {l}
          </option>
        ))}
      </select>
      {needsValue && <ValueInput q={q} op={leaf.op} value={leaf.value} lang={lang} onChange={(value) => set({ value } as Partial<Leaf>)} />}
    </span>
  );
}

function SubjectSelect({ value, onChange, questions, survey, lang }: { value: string; onChange: (v: string) => void; questions: Question[]; survey: Survey; lang: string }) {
  return (
    <select aria-label="Condition subject" value={value} onChange={(e) => onChange(e.target.value)} className="subject">
      <optgroup label="Questions">
        {questions.map((q) => (
          <option key={q.id} value={`q:${q.id}`}>
            {q.id}
            {"title" in q && q.title ? ` – ${lt(q.title, lang).slice(0, 40)}` : ""}
          </option>
        ))}
      </optgroup>
      {!!survey.variables?.length && (
        <optgroup label="Variables">
          {survey.variables.map((v) => (
            <option key={v.id} value={`v:${v.id}`}>
              var.{v.id}
            </option>
          ))}
        </optgroup>
      )}
      {!!survey.hiddenFields?.length && (
        <optgroup label="Hidden fields">
          {survey.hiddenFields.map((h) => (
            <option key={h.id} value={`h:${h.id}`}>
              hidden.{h.id}
            </option>
          ))}
        </optgroup>
      )}
      <option value="expr">Expression…</option>
    </select>
  );
}

type Scalar = string | number | boolean;

function ValueInput({ q, op, value, lang, onChange }: { q: Question | undefined; op: Op; value: unknown; lang: string; onChange: (v: Scalar | Scalar[] | undefined) => void }) {
  const choices = choicesFor(q, lang);
  const many = op === "includesAny" || op === "includesAll" || op === "includesNone";
  const numeric = !!q && (NUMERIC.has(q.type) || (q.type === "open_text" && q.inputType === "number"));
  const parse = (s: string): Scalar => (numeric && s.trim() !== "" && !Number.isNaN(Number(s)) ? Number(s) : s);
  if (op === "between") {
    const [a, b] = Array.isArray(value) ? value : [undefined, undefined];
    const t = q?.type === "date" ? "date" : "number";
    return (
      <span className="row">
        <input type={t} aria-label="From" className="w-num" value={a === undefined ? "" : String(a)} onChange={(e) => onChange([parse(e.target.value), (b ?? "") as Scalar])} />
        and
        <input type={t} aria-label="To" className="w-num" value={b === undefined ? "" : String(b)} onChange={(e) => onChange([(a ?? "") as Scalar, parse(e.target.value)])} />
      </span>
    );
  }
  if (choices && many) {
    const picked = Array.isArray(value) ? value : value === undefined ? [] : [value];
    return (
      <span className="chips" role="group" aria-label="Values">
        {choices.map((ch) => (
          <label key={String(ch.id)} className={`chip ${picked.includes(ch.id) ? "on" : ""}`}>
            <input type="checkbox" checked={picked.includes(ch.id)} onChange={(e) => onChange(e.target.checked ? [...picked, ch.id] as Scalar[] : (picked.filter((x) => x !== ch.id) as Scalar[]))} />
            {ch.label}
          </label>
        ))}
      </span>
    );
  }
  if (choices)
    return (
      <select aria-label="Value" value={value === undefined ? "" : JSON.stringify(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : (JSON.parse(e.target.value) as Scalar))}>
        <option value="">(choose)</option>
        {choices.map((ch) => (
          <option key={String(ch.id)} value={JSON.stringify(ch.id)}>
            {ch.label}
          </option>
        ))}
      </select>
    );
  return <input aria-label="Value" type={q?.type === "date" ? "date" : numeric ? "number" : "text"} className="w-num" value={value === undefined ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : parse(e.target.value))} />;
}
