/**
 * Logic builder: routing rules per page (visual if/then editor, reorder),
 * display conditions, quotas (with live progress, add/edit/remove), variables
 * and hidden fields. Every change is the same tool call an agent makes.
 */
import { useEffect, useState } from "react";
import type { Quota, Survey } from "@wexmira/schema";

type Variable = NonNullable<Survey["variables"]>[number];
import { errorText, tool } from "../api";
import { useSurvey } from "../pages/SurveyDetail";
import { actionText, conditionText, lt } from "../util";
import { InlineText } from "./InlineText";
import { QuotaForm, RuleForm } from "./creator/RuleEditor";

type QuotaRow = Quota & { completed: number; remaining: number; full: boolean };

export function Logic() {
  const { detail, lang, canEdit, edit } = useSurvey();
  const s = detail.survey;
  const [quotas, setQuotas] = useState<QuotaRow[]>([]);
  const [error, setError] = useState("");
  /** "new:<pageId>" or a rule id being edited; "quota:new" or "quota:<id>". */
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    tool<QuotaRow[]>("list_quotas", { surveyId: detail.id })
      .then(setQuotas)
      .catch((e) => setError(errorText(e)));
  }, [detail.id, detail.revision]);

  const conditions = s.pages.flatMap((p) => [
    ...(p.showIf ? [{ target: `page ${p.id}`, kind: "shown if", c: p.showIf }] : []),
    ...p.questions.flatMap((q) => {
      const items = [q, ...(q.type === "panel" ? q.questions : q.type === "dynamic_panel" ? q.template : [])];
      return items.flatMap((x) =>
        (["showIf", "enableIf", "requiredIf"] as const).flatMap((k) => (k in x && (x as Record<string, unknown>)[k] ? [{ target: x.id, kind: k === "showIf" ? "shown if" : k === "enableIf" ? "enabled if" : "required if", c: (x as never)[k] }] : [])),
      );
    }),
  ]);

  return (
    <div className="logic">
      {error && <p className="error">{error}</p>}
      <h2 className="section-title">Routing rules</h2>
      <p className="muted small">Checked in order after each page is answered: set-variable and pre-fill actions always run; the first jump or end wins.</p>
      {s.pages.every((p) => !p.logic?.length) && <p className="muted">No routing rules: pages follow in order.</p>}
      {s.pages
        .filter((p) => p.logic?.length || canEdit)
        .map((p) => (
          <section key={p.id} className="card" aria-label={`Rules on ${p.id}`}>
            <div className="card-head">
              <span className="kind kind-page">After page</span>
              <span className="mono">{p.id}</span>
              <span className="muted">{lt(p.title, lang)}</span>
              <span className="spacer" />
              {canEdit && open !== `new:${p.id}` && (
                <button className="ghost small" onClick={() => setOpen(`new:${p.id}`)}>
                  + Add rule
                </button>
              )}
            </div>
            {!!p.logic?.length && (
              <ol className="rules">
                {p.logic.map((r, i) =>
                  open === r.id ? (
                    <li key={r.id}>
                      <RuleForm survey={s} pageId={p.id} lang={lang} initial={r} saveLabel="Save rule" onCancel={() => setOpen(null)} onSave={async (n) => (await edit("update_logic_rule", { ruleId: r.id, ...n })) && setOpen(null)} />
                    </li>
                  ) : (
                    <li key={r.id ?? i}>
                      <span className="mono small muted">{r.id}</span>
                      <span className="rule">
                        <b>if</b> <code>{conditionText(r.if)}</code> <b>then</b> {r.then.map((a) => actionText(a, s)).join(", ")}
                      </span>
                      {canEdit && r.id && (
                        <span className="row">
                          <button className="ghost tiny" disabled={i === 0} aria-label={`Move rule ${r.id} up`} onClick={() => edit("move_logic_rule", { ruleId: r.id, index: i - 1 })}>
                            ↑
                          </button>
                          <button className="ghost tiny" disabled={i === p.logic!.length - 1} aria-label={`Move rule ${r.id} down`} onClick={() => edit("move_logic_rule", { ruleId: r.id, index: i + 1 })}>
                            ↓
                          </button>
                          <button className="ghost tiny" aria-label={`Edit rule ${r.id}`} onClick={() => setOpen(r.id!)}>
                            edit
                          </button>
                          <button className="ghost tiny danger" aria-label={`Remove rule ${r.id}`} onClick={() => edit("remove_logic_rule", { ruleId: r.id })}>
                            ×
                          </button>
                        </span>
                      )}
                    </li>
                  ),
                )}
              </ol>
            )}
            {open === `new:${p.id}` && <RuleForm survey={s} pageId={p.id} lang={lang} saveLabel="Add rule" onCancel={() => setOpen(null)} onSave={async (n) => (await edit("add_logic_rule", { pageId: p.id, ...n })) && setOpen(null)} />}
          </section>
        ))}

      <h2 className="section-title">Display conditions</h2>
      {conditions.length ? (
        <table className="table compact">
          <tbody>
            {conditions.map((c, i) => (
              <tr key={i}>
                <td className="mono">{c.target}</td>
                <td>{c.kind}</td>
                <td>
                  <code>{conditionText(c.c)}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">Every page and question is always shown.</p>
      )}

      <div className="row section-title">
        <h2>Quotas</h2>
        {canEdit && open !== "quota:new" && (
          <button className="ghost small" onClick={() => setOpen("quota:new")}>
            + Add quota
          </button>
        )}
      </div>
      {open === "quota:new" && <QuotaForm survey={s} lang={lang} onCancel={() => setOpen(null)} onSave={async (q) => (await edit("set_quota", { quota: q })) && setOpen(null)} />}
      {quotas.length ? (
        <div className="grid-2">
          {quotas.map((q) => (
            <section key={q.id} className={`card quota ${q.full ? "quota-full" : ""}`} aria-label={`Quota ${q.id}`}>
              <div className="card-head">
                <b>{q.name ?? q.id}</b>
                <span className="mono small muted">{q.id}</span>
                {q.active === false && <span className="badge">counting only</span>}
                {q.full && <span className="pill pill-closed">full</span>}
              </div>
              <div className="bar" aria-label={`${q.completed} of ${q.limit}`}>
                <div style={{ width: `${Math.min(100, (q.completed / q.limit) * 100)}%` }} />
              </div>
              <p className="small">
                {q.completed} of{" "}
                <InlineText value={String(q.limit)} label={`Limit of ${q.id}`} disabled={!canEdit} onSave={(v) => (Number(v) >= 1 ? edit("set_quota", { quota: stripCounts(q, { limit: Math.round(Number(v)) }) }) : undefined)} /> complete · {q.remaining} left
              </p>
              <p className="small">
                when <code>{conditionText(q.when)}</code>
                {q.checkAfterPage && <> · checked after page <span className="mono">{q.checkAfterPage}</span></>}
                {q.ending && <> · ends with <span className="mono">{q.ending}</span></>}
              </p>
              {canEdit && (
                <div className="row">
                  <button className="ghost small" onClick={() => edit("set_quota", { quota: stripCounts(q, { active: q.active === false ? undefined : false }) })}>
                    {q.active === false ? "Enforce limit" : "Count only (don't screen out)"}
                  </button>
                  <button className="ghost small" aria-label={`Edit quota ${q.id}`} onClick={() => setOpen(`quota:${q.id}`)}>
                    Edit
                  </button>
                  <button className="ghost small danger" aria-label={`Remove quota ${q.id}`} onClick={() => confirm(`Remove quota ${q.id}? Its counts are kept for reporting.`) && edit("remove_quota", { quotaId: q.id })}>
                    Remove
                  </button>
                </div>
              )}
              {open === `quota:${q.id}` && <QuotaForm survey={s} lang={lang} initial={stripCounts(q, {})} onCancel={() => setOpen(null)} onSave={async (n) => (await edit("set_quota", { quota: n })) && setOpen(null)} />}
            </section>
          ))}
        </div>
      ) : (
        <p className="muted">No quotas.</p>
      )}

      <div className="grid-2">
        <section className="card">
          <h3>Variables</h3>
          {s.variables?.length ? (
            <ul className="plain">
              {s.variables.map((v) => (
                <li key={v.id}>
                  <span className="mono">{v.id}</span> <span className="muted">{v.type}</span>
                  {v.expression ? <code> = {v.expression}</code> : v.initial !== undefined ? <span className="muted"> starts at {String(v.initial)}</span> : null}
                  {canEdit && (
                    <button className="ghost tiny danger" aria-label={`Remove variable ${v.id}`} onClick={() => edit("set_variable", { variable: v, remove: true })}>
                      ×
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">None.</p>
          )}
          {canEdit && <NewVariable onAdd={(v) => edit("set_variable", { variable: v })} />}
        </section>
        <section className="card">
          <h3>Hidden fields</h3>
          {s.hiddenFields?.length ? (
            <ul className="plain">
              {s.hiddenFields.map((h) => (
                <li key={h.id}>
                  <span className="mono">{h.id}</span> {h.description && <span className="muted">{h.description}</span>}
                  {canEdit && (
                    <button className="ghost tiny danger" aria-label={`Remove hidden field ${h.id}`} onClick={() => edit("set_hidden_field", { field: h, remove: true })}>
                      ×
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">None.</p>
          )}
          {canEdit && <NewHidden onAdd={(field) => edit("set_hidden_field", { field })} />}
        </section>
      </div>
    </div>
  );
}

function stripCounts(q: QuotaRow, patch: Partial<Quota>): Quota {
  const { completed: _c, remaining: _r, full: _f, ...quota } = q;
  const next: Record<string, unknown> = { ...quota, ...patch };
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  return next as Quota;
}

function NewVariable({ onAdd }: { onAdd: (v: Variable) => Promise<boolean> }) {
  const [id, setId] = useState("");
  const [type, setType] = useState<"number" | "text">("number");
  const [expr, setExpr] = useState("");
  return (
    <form
      className="row wrap"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await onAdd({ id, type, ...(expr ? { expression: expr } : type === "number" ? { initial: 0 } : {}) })) {
          setId("");
          setExpr("");
        }
      }}
    >
      <input aria-label="New variable id" placeholder="score" value={id} onChange={(e) => setId(e.target.value)} className="w-num" />
      <select aria-label="New variable type" value={type} onChange={(e) => setType(e.target.value as "number" | "text")}>
        <option value="number">number</option>
        <option value="text">text</option>
      </select>
      <input aria-label="New variable expression" className="mono" placeholder="calculated: {q.a} + {q.b} (optional)" value={expr} onChange={(e) => setExpr(e.target.value)} />
      <button disabled={!id}>Add variable</button>
    </form>
  );
}

function NewHidden({ onAdd }: { onAdd: (h: { id: string; description?: string }) => Promise<boolean> }) {
  const [id, setId] = useState("");
  const [description, setDescription] = useState("");
  return (
    <form
      className="row wrap"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await onAdd({ id, ...(description ? { description } : {}) })) {
          setId("");
          setDescription("");
        }
      }}
    >
      <input aria-label="New hidden field id" placeholder="segment" value={id} onChange={(e) => setId(e.target.value)} className="w-num" />
      <input aria-label="New hidden field description" placeholder="description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} />
      <button disabled={!id}>Add hidden field</button>
    </form>
  );
}
