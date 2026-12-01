/**
 * Logic builder pieces: a routing rule (condition + actions), the actions list
 * (jump to a page, end with an ending, set a variable, pre-fill an answer) and
 * a quota form. They produce the same JSON as add_logic_rule / set_quota.
 */
import { useState } from "react";
import { allQuestions, type Action, type Condition, type Quota, type Survey } from "@wexmira/schema";
import { lt } from "../../util";
import { ConditionEditor } from "./ConditionEditor";

export function ActionsEditor({ value, onChange, survey, pageId, lang }: { value: Action[]; onChange: (a: Action[]) => void; survey: Survey; pageId: string; lang: string }) {
  const later = survey.pages.slice(survey.pages.findIndex((p) => p.id === pageId) + 1);
  const laterQuestions = later.flatMap((p) => allQuestions({ ...survey, pages: [p] })).filter((q) => !["statement", "image", "panel", "expression"].includes(q.type));
  const set = (i: number, a: Action) => onChange(value.map((x, j) => (j === i ? a : x)));
  const fresh = (type: Action["type"]): Action =>
    type === "jumpTo"
      ? { type, page: later[0]?.id ?? pageId }
      : type === "end"
        ? { type, ...(survey.endings?.[0] ? { ending: survey.endings[0].id } : {}) }
        : type === "setVariable"
          ? { type, variable: survey.variables?.[0]?.id ?? "score", add: 1 }
          : { type, question: laterQuestions[0]?.id ?? "q", value: "" };
  return (
    <div className="actions-editor">
      {value.map((a, i) => (
        <div key={i} className="row wrap action-row">
          <select aria-label={`Action ${i + 1}`} value={a.type} onChange={(e) => set(i, fresh(e.target.value as Action["type"]))}>
            <option value="jumpTo">Jump to page</option>
            <option value="end">End the survey</option>
            <option value="setVariable">Set variable</option>
            <option value="setAnswer">Pre-fill an answer</option>
          </select>
          {a.type === "jumpTo" && (
            <select aria-label="Jump target" value={a.page} onChange={(e) => set(i, { ...a, page: e.target.value })}>
              {later.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id}
                  {p.title ? ` – ${lt(p.title, lang).slice(0, 40)}` : ""}
                </option>
              ))}
              {!later.some((p) => p.id === a.page) && <option value={a.page}>{a.page} (not a later page)</option>}
            </select>
          )}
          {a.type === "end" && (
            <select aria-label="Ending" value={a.ending ?? ""} onChange={(e) => set(i, e.target.value ? { type: "end", ending: e.target.value } : { type: "end" })}>
              <option value="">(default ending)</option>
              {(survey.endings ?? []).map((e) => (
                <option key={e.id} value={e.id}>
                  {e.id} ({e.kind ?? "complete"})
                </option>
              ))}
            </select>
          )}
          {a.type === "setVariable" && <SetVariable a={a} survey={survey} onChange={(n) => set(i, n)} />}
          {a.type === "setAnswer" && (
            <>
              <select aria-label="Question to pre-fill" value={a.question} onChange={(e) => set(i, { ...a, question: e.target.value })}>
                {laterQuestions.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.id}
                  </option>
                ))}
              </select>
              <input aria-label="Pre-fill expression" className="mono" placeholder="{q.city} or a value" value={a.expr ?? (a.value === undefined ? "" : String(a.value))} onChange={(e) => set(i, e.target.value.includes("{") ? { type: "setAnswer", question: a.question, expr: e.target.value } : { type: "setAnswer", question: a.question, value: e.target.value })} />
            </>
          )}
          {value.length > 1 && (
            <button type="button" className="ghost tiny danger" aria-label={`Remove action ${i + 1}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>
              ×
            </button>
          )}
        </div>
      ))}
      <button type="button" className="ghost small" onClick={() => onChange([...value, fresh("setVariable")])}>
        + Add action
      </button>
    </div>
  );
}

function SetVariable({ a, survey, onChange }: { a: Extract<Action, { type: "setVariable" }>; survey: Survey; onChange: (a: Action) => void }) {
  const mode = a.add !== undefined ? "add" : a.expr !== undefined ? "expr" : "value";
  const vars = survey.variables ?? [];
  return (
    <>
      <select aria-label="Variable" value={a.variable} onChange={(e) => onChange({ ...a, variable: e.target.value })}>
        {vars.map((v) => (
          <option key={v.id} value={v.id}>
            {v.id}
          </option>
        ))}
        {!vars.some((v) => v.id === a.variable) && <option value={a.variable}>{a.variable} (add it under Variables)</option>}
      </select>
      <select
        aria-label="Variable change"
        value={mode}
        onChange={(e) =>
          onChange(e.target.value === "add" ? { type: "setVariable", variable: a.variable, add: 1 } : e.target.value === "expr" ? { type: "setVariable", variable: a.variable, expr: "0" } : { type: "setVariable", variable: a.variable, value: 0 })
        }
      >
        <option value="value">= value</option>
        <option value="add">+= number</option>
        <option value="expr">= expression</option>
      </select>
      <input
        aria-label="Variable value"
        className={`mono ${mode === "add" ? "w-num" : ""}`}
        type={mode === "add" ? "number" : "text"}
        value={mode === "add" ? String(a.add) : mode === "expr" ? (a.expr ?? "") : String(a.value ?? "")}
        onChange={(e) => {
          const t = e.target.value;
          if (mode === "add") onChange({ type: "setVariable", variable: a.variable, add: Number(t) || 0 });
          else if (mode === "expr") onChange({ type: "setVariable", variable: a.variable, expr: t || "0" });
          else onChange({ type: "setVariable", variable: a.variable, value: t !== "" && !Number.isNaN(Number(t)) ? Number(t) : t });
        }}
      />
    </>
  );
}

/** Add or edit one rule: if <condition> then <actions>. */
export function RuleForm({
  survey,
  pageId,
  lang,
  initial,
  onSave,
  onCancel,
  saveLabel,
}: {
  survey: Survey;
  pageId: string;
  lang: string;
  initial?: { if: Condition; then: Action[] };
  onSave: (r: { if: Condition; then: Action[] }) => Promise<unknown>;
  onCancel: () => void;
  saveLabel: string;
}) {
  const later = survey.pages.slice(survey.pages.findIndex((p) => p.id === pageId) + 1);
  const [cond, setCond] = useState<Condition | undefined>(initial?.if);
  const [then, setThen] = useState<Action[]>(initial?.then ?? [later[0] ? { type: "jumpTo", page: later[0].id } : { type: "end" }]);
  return (
    <div className="rule-form" aria-label={`Rule editor for ${pageId}`}>
      <div className="rule-part">
        <b>If</b>
        <ConditionEditor value={cond} onChange={(c) => setCond(c ?? undefined)} survey={survey} lang={lang} label={`Rule condition on ${pageId}`} />
      </div>
      <div className="rule-part">
        <b>Then</b>
        <ActionsEditor value={then} onChange={setThen} survey={survey} pageId={pageId} lang={lang} />
      </div>
      <div className="row">
        <button type="button" className="primary small" disabled={!cond} onClick={() => cond && onSave({ if: cond, then })}>
          {saveLabel}
        </button>
        <button type="button" className="ghost small" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function QuotaForm({ survey, lang, initial, onSave, onCancel }: { survey: Survey; lang: string; initial?: Quota; onSave: (q: Quota) => Promise<unknown>; onCancel: () => void }) {
  const [q, setQ] = useState<Partial<Quota>>(initial ?? { id: freeQuotaId(survey), limit: 100 });
  const valid = !!q.id && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(q.id) && !!q.when && (q.limit ?? 0) >= 1;
  return (
    <section className="card quota-form" aria-label={initial ? `Edit quota ${initial.id}` : "New quota"}>
      <div className="grid-form">
        <label>
          Id
          <input value={q.id ?? ""} disabled={!!initial} onChange={(e) => setQ({ ...q, id: e.target.value })} aria-label="Quota id" />
        </label>
        <label>
          Name
          <input value={q.name ?? ""} onChange={(e) => setQ({ ...q, name: e.target.value || undefined })} aria-label="Quota name" />
        </label>
        <label>
          Limit (completes)
          <input type="number" min={1} value={q.limit ?? ""} onChange={(e) => setQ({ ...q, limit: Math.max(1, Math.round(Number(e.target.value))) })} aria-label="Quota limit" />
        </label>
        <label>
          Check early after page
          <select value={q.checkAfterPage ?? ""} onChange={(e) => setQ({ ...q, checkAfterPage: e.target.value || undefined })} aria-label="Check after page">
            <option value="">(only at the end)</option>
            {survey.pages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id}
              </option>
            ))}
          </select>
        </label>
        <label>
          Quota-full ending
          <select value={q.ending ?? ""} onChange={(e) => setQ({ ...q, ending: e.target.value || undefined })} aria-label="Quota ending">
            <option value="">(first quota-full or screenout ending)</option>
            {(survey.endings ?? []).map((e) => (
              <option key={e.id} value={e.id}>
                {e.id} ({e.kind ?? "complete"})
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="rule-part">
        <b>Counts responses where</b>
        <ConditionEditor value={q.when} onChange={(c) => setQ({ ...q, when: c ?? undefined })} survey={survey} lang={lang} label="Quota condition" />
      </div>
      <div className="row">
        <button
          type="button"
          className="primary small"
          disabled={!valid}
          onClick={() => {
            const out = Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined)) as Quota;
            void onSave(out);
          }}
        >
          Save quota
        </button>
        <button type="button" className="ghost small" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

function freeQuotaId(s: Survey): string {
  const used = new Set((s.quotas ?? []).map((q) => q.id));
  for (let n = 1; ; n++) if (!used.has(`quota${n}`)) return `quota${n}`;
}
