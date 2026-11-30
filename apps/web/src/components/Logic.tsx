/** Routing rules, display conditions, quotas (with live progress), variables and hidden fields. */
import { useEffect, useState } from "react";
import type { Quota } from "@wexmira/schema";
import { errorText, tool } from "../api";
import { useSurvey } from "../pages/SurveyDetail";
import { actionText, conditionText, lt } from "../util";
import { InlineText } from "./InlineText";

type QuotaRow = Quota & { completed: number; remaining: number; full: boolean };

export function Logic() {
  const { detail, lang, canEdit, edit } = useSurvey();
  const s = detail.survey;
  const [quotas, setQuotas] = useState<QuotaRow[]>([]);
  const [error, setError] = useState("");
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
        .filter((p) => p.logic?.length)
        .map((p) => (
          <section key={p.id} className="card" aria-label={`Rules on ${p.id}`}>
            <div className="card-head">
              <span className="kind kind-page">After page</span>
              <span className="mono">{p.id}</span>
              <span className="muted">{lt(p.title, lang)}</span>
            </div>
            <ol className="rules">
              {p.logic!.map((r, i) => (
                <li key={r.id ?? i}>
                  <span className="mono small muted">{r.id}</span>
                  <span className="rule">
                    <b>if</b> <code>{conditionText(r.if)}</code> <b>then</b> {r.then.map((a) => actionText(a, s)).join(", ")}
                  </span>
                  {canEdit && r.id && (
                    <button className="ghost tiny danger" aria-label={`Remove rule ${r.id}`} onClick={() => edit("remove_logic_rule", { ruleId: r.id })}>
                      ×
                    </button>
                  )}
                </li>
              ))}
            </ol>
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

      <h2 className="section-title">Quotas</h2>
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
                <button className="ghost small" onClick={() => edit("set_quota", { quota: stripCounts(q, { active: q.active === false ? undefined : false }) })}>
                  {q.active === false ? "Enforce limit" : "Count only (don't screen out)"}
                </button>
              )}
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
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">None.</p>
          )}
        </section>
        <section className="card">
          <h3>Hidden fields</h3>
          {s.hiddenFields?.length ? (
            <ul className="plain">
              {s.hiddenFields.map((h) => (
                <li key={h.id}>
                  <span className="mono">{h.id}</span> {h.description && <span className="muted">{h.description}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">None.</p>
          )}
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
