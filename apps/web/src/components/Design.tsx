/**
 * The survey's structure: welcome page, pages with their questions and
 * options, and end pages. Editors can change titles, texts, options and
 * required flags, add, move, duplicate and remove questions and pages.
 * Every change is one Wexmira tool call (the same as over MCP).
 */
import { useState } from "react";
import type { Option, Page, Question, Survey } from "@wexmira/schema";
import { useSurvey } from "../pages/SurveyDetail";
import { conditionText, freeId, lt, setLt } from "../util";
import { InlineText } from "./InlineText";

const NEW_TYPES: { type: string; label: string }[] = [
  { type: "single_choice", label: "Single choice" },
  { type: "multiple_choice", label: "Multiple choice" },
  { type: "dropdown", label: "Dropdown" },
  { type: "open_text", label: "Text" },
  { type: "rating", label: "Rating" },
  { type: "nps", label: "NPS (0-10)" },
  { type: "csat", label: "CSAT" },
  { type: "boolean", label: "Yes / no" },
  { type: "date", label: "Date" },
  { type: "matrix", label: "Matrix" },
  { type: "ranking", label: "Ranking" },
  { type: "statement", label: "Statement (text only)" },
];

function newQuestion(survey: Survey, type: string, title: string): Record<string, unknown> {
  const q: Record<string, unknown> = { id: freeId(survey, "q"), type, title };
  if (["single_choice", "multiple_choice", "dropdown", "ranking"].includes(type))
    q.options = [
      { id: "opt1", label: "Option 1" },
      { id: "opt2", label: "Option 2" },
    ];
  if (type === "matrix") {
    q.rows = [{ id: "row1", label: "Row 1" }];
    q.columns = [1, 2, 3, 4, 5].map((n) => ({ id: `c${n}`, label: String(n), value: n }));
  }
  return q;
}

const NOT_ANSWERABLE = new Set(["statement", "image", "panel", "expression"]);

export function Design() {
  const { detail, lang, canEdit, edit } = useSurvey();
  const s = detail.survey;
  const T = (v: Parameters<typeof lt>[0]) => lt(v, lang);
  const S = (old: Parameters<typeof lt>[0], v: string) => setLt(old, lang, v, s.defaultLanguage ?? "en");

  return (
    <div className="design">
      <section className="card welcome-card" aria-label="Welcome page">
        <div className="card-head">
          <span className="kind kind-welcome">Welcome page</span>
          {canEdit && s.welcome && (
            <button className="ghost small danger" onClick={() => edit("set_welcome_page", { welcome: null })}>
              Remove
            </button>
          )}
        </div>
        {s.welcome ? (
          <>
            <h3>
              <InlineText value={T(s.welcome.title)} label="Welcome title" disabled={!canEdit} onSave={(v) => edit("set_welcome_page", { welcome: { ...s.welcome, title: S(s.welcome!.title, v) } })} />
            </h3>
            <p>
              <InlineText multiline value={T(s.welcome.message)} placeholder="Add a message" label="Welcome message" disabled={!canEdit} onSave={(v) => edit("set_welcome_page", { welcome: { ...s.welcome, message: S(s.welcome!.message, v) } })} />
            </p>
            <p className="muted small">
              Button “{T(s.welcome.buttonLabel) || "Start"}”{s.welcome.estimatedMinutes ? ` · about ${s.welcome.estimatedMinutes} min` : ""}
            </p>
          </>
        ) : canEdit ? (
          <button onClick={() => edit("set_welcome_page", { welcome: { title: "Welcome", buttonLabel: "Start" } })}>Add a welcome page</button>
        ) : (
          <p className="muted">No welcome page.</p>
        )}
      </section>

      {s.pages.map((p, i) => (
        <PageCard key={p.id} page={p} index={i} />
      ))}
      {canEdit && (
        <button className="add-page" onClick={() => edit("add_page", { page: { id: freeId(s, "page"), questions: [newQuestion(s, "open_text", "New question")] } })}>
          + Add page
        </button>
      )}

      <h2 className="section-title">End pages</h2>
      <div className="grid-3">
        {(s.endings ?? []).map((e) => (
          <section key={e.id} className={`card ending ending-${e.kind ?? "complete"}`} aria-label={`Ending ${e.id}`}>
            <div className="card-head">
              <span className={`kind kind-${e.kind ?? "complete"}`}>{(e.kind ?? "complete").replace("_", " ")}</span>
              <span className="mono small">{e.id}</span>
              {canEdit && (
                <button className="ghost small danger" onClick={() => edit("remove_ending", { endingId: e.id })}>
                  Remove
                </button>
              )}
            </div>
            <h3>
              <InlineText value={T(e.title)} label={`Ending ${e.id} title`} disabled={!canEdit} onSave={(v) => edit("set_ending", { ending: { ...e, title: S(e.title, v) } })} />
            </h3>
            <p>
              <InlineText multiline value={T(e.message)} placeholder="Add a message" label={`Ending ${e.id} message`} disabled={!canEdit} onSave={(v) => edit("set_ending", { ending: { ...e, message: S(e.message, v) } })} />
            </p>
            {e.redirectUrl && <p className="small muted">Redirects to {e.redirectUrl}</p>}
          </section>
        ))}
        {canEdit && <NewEnding />}
      </div>
    </div>
  );
}

function NewEnding() {
  const { detail, edit } = useSurvey();
  const [kind, setKind] = useState("complete");
  return (
    <section className="card ending new-ending">
      <h3>Add an end page</h3>
      <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="New ending kind">
        <option value="complete">complete (thank you)</option>
        <option value="screenout">screenout (not eligible)</option>
        <option value="quota_full">quota full</option>
      </select>
      <button
        onClick={() =>
          edit("set_ending", {
            ending: { id: freeId(detail.survey, kind === "complete" ? "thanks" : kind), kind, title: kind === "complete" ? "Thank you!" : kind === "screenout" ? "Thanks for your time" : "We have enough answers from your group" },
          })
        }
      >
        Add
      </button>
    </section>
  );
}

function PageCard({ page, index }: { page: Page; index: number }) {
  const { detail, lang, canEdit, edit } = useSurvey();
  const s = detail.survey;
  const [type, setType] = useState("single_choice");
  const [title, setTitle] = useState("");
  return (
    <section className="card page-card" aria-label={`Page ${page.id}`}>
      <div className="card-head">
        <span className="kind kind-page">Page {index + 1}</span>
        <span className="mono small">{page.id}</span>
        {page.showIf && <span className="badge badge-cond" title="Display condition">shown if {conditionText(page.showIf)}</span>}
        {page.randomizeQuestions && <span className="badge">random question order</span>}
        {page.randomGroup && <span className="badge">random group {page.randomGroup}</span>}
        {page.timeLimitSeconds && <span className="badge">{page.timeLimitSeconds}s limit</span>}
        {!!page.logic?.length && <span className="badge badge-logic">{page.logic.length} rule{page.logic.length > 1 ? "s" : ""}</span>}
        <span className="spacer" />
        {canEdit && (
          <>
            <button className="ghost small" disabled={index === 0} onClick={() => edit("move_page", { pageId: page.id, index: index - 1 })} aria-label={`Move page ${page.id} up`}>
              ↑
            </button>
            <button className="ghost small" disabled={index === s.pages.length - 1} onClick={() => edit("move_page", { pageId: page.id, index: index + 1 })} aria-label={`Move page ${page.id} down`}>
              ↓
            </button>
            <button className="ghost small" onClick={() => edit("duplicate_page", { pageId: page.id })}>
              Duplicate
            </button>
            <button className="ghost small danger" onClick={() => confirm(`Remove page ${page.id} and its questions?`) && edit("remove_page", { pageId: page.id })}>
              Remove
            </button>
          </>
        )}
      </div>
      <h3>
        <InlineText value={lt(page.title, lang)} placeholder="Untitled page" label={`Page ${page.id} title`} disabled={!canEdit} onSave={(v) => edit("update_page", { pageId: page.id, title: setLt(page.title, lang, v, s.defaultLanguage ?? "en") })} />
      </h3>
      <ol className="questions">
        {page.questions.map((q, qi) => (
          <QuestionRow key={q.id} q={q} index={qi} count={page.questions.length} parent={page.id} />
        ))}
      </ol>
      {canEdit && (
        <form
          className="row add-question"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await edit("add_question", { pageId: page.id, question: newQuestion(s, type, title || "New question") })) setTitle("");
          }}
        >
          <select value={type} onChange={(e) => setType(e.target.value)} aria-label={`New question type on ${page.id}`}>
            {NEW_TYPES.map((t) => (
              <option key={t.type} value={t.type}>
                {t.label}
              </option>
            ))}
          </select>
          <input placeholder="Question text" value={title} onChange={(e) => setTitle(e.target.value)} aria-label={`New question text on ${page.id}`} />
          <button>Add question</button>
        </form>
      )}
    </section>
  );
}

function QuestionRow({ q, index, count, parent }: { q: Question; index: number; count: number; parent: string }) {
  const { detail, lang, canEdit, edit } = useSurvey();
  const def = detail.survey.defaultLanguage ?? "en";
  const patch = (p: Record<string, unknown>) => edit("update_question", { questionId: q.id, patch: p });
  const title = "title" in q ? q.title : undefined;
  const options = "options" in q ? (q.options as Option[]) : null;

  return (
    <li className="question" aria-label={`Question ${q.id}`}>
      <div className="q-head">
        <span className="mono q-id">{q.id}</span>
        <span className={`type type-${q.type}`}>{q.type.replace(/_/g, " ")}</span>
        {"required" in q && q.required && <span className="badge badge-req">required</span>}
        {"showIf" in q && q.showIf && <span className="badge badge-cond">shown if {conditionText(q.showIf)}</span>}
        {"enableIf" in q && q.enableIf && <span className="badge badge-cond">enabled if {conditionText(q.enableIf)}</span>}
        {"requiredIf" in q && q.requiredIf && <span className="badge badge-cond">required if {conditionText(q.requiredIf)}</span>}
        {"randomize" in q && q.randomize && <span className="badge">random order</span>}
        {"optionsFrom" in q && q.optionsFrom && <span className="badge">options from {q.optionsFrom.question}</span>}
        {"expression" in q && typeof q.expression === "string" && <span className="badge mono">= {q.expression}</span>}
        <span className="spacer" />
        {canEdit && (
          <>
            {!NOT_ANSWERABLE.has(q.type) && (
              <label className="check small">
                <input type="checkbox" checked={!!("required" in q && q.required)} onChange={(e) => patch({ required: e.target.checked || null })} /> required
              </label>
            )}
            <button className="ghost small" disabled={index === 0} onClick={() => edit("move_question", { questionId: q.id, toPageId: parent, index: index - 1 })} aria-label={`Move ${q.id} up`}>
              ↑
            </button>
            <button className="ghost small" disabled={index === count - 1} onClick={() => edit("move_question", { questionId: q.id, toPageId: parent, index: index + 1 })} aria-label={`Move ${q.id} down`}>
              ↓
            </button>
            <button className="ghost small" onClick={() => edit("duplicate_question", { questionId: q.id })}>
              Duplicate
            </button>
            <button className="ghost small danger" onClick={() => edit("remove_question", { questionId: q.id })} aria-label={`Remove ${q.id}`}>
              Remove
            </button>
          </>
        )}
      </div>
      {title !== undefined && (
        <div className="q-title">
          <InlineText value={lt(title, lang)} label={`Title of ${q.id}`} disabled={!canEdit} onSave={(v) => patch({ title: setLt(title, lang, v, def) })} />
        </div>
      )}
      {options && (
        <ul className="options">
          {options.map((o, oi) => (
            <li key={o.id}>
              <span className="opt-mark" aria-hidden>
                {q.type === "multiple_choice" || q.type === "tagbox" ? "☐" : q.type === "ranking" ? `${oi + 1}.` : "○"}
              </span>
              <InlineText value={lt(o.label, lang)} label={`Option ${o.id} of ${q.id}`} disabled={!canEdit} onSave={(v) => patch({ options: options.map((x) => (x.id === o.id ? { ...x, label: setLt(x.label, lang, v, def) } : x)) })} />
              <span className="mono small muted">{o.id}</span>
              {o.exclusive && <span className="badge">exclusive</span>}
              {o.showIf && <span className="badge badge-cond">if {conditionText(o.showIf)}</span>}
              {canEdit && options.length > 1 && (
                <button className="ghost tiny danger" aria-label={`Remove option ${o.id} of ${q.id}`} onClick={() => patch({ options: options.filter((x) => x.id !== o.id) })}>
                  ×
                </button>
              )}
            </li>
          ))}
          {"allowOther" in q && q.allowOther && (
            <li className="muted">
              <span className="opt-mark">○</span> {lt("otherLabel" in q ? q.otherLabel : undefined, lang) || "Other"} (text)
            </li>
          )}
          {canEdit && (
            <li>
              <button
                className="ghost small"
                onClick={() => {
                  let n = options.length + 1;
                  while (options.some((o) => o.id === `opt${n}`)) n++;
                  void patch({ options: [...options, { id: `opt${n}`, label: `Option ${n}` }] });
                }}
              >
                + Add option
              </button>
            </li>
          )}
        </ul>
      )}
      {q.type === "matrix" && (
        <div className="matrix-view small">
          <span className="muted">Rows:</span> {q.rows.map((r) => lt(r.label, lang)).join(" · ")}
          <br />
          <span className="muted">Columns:</span> {q.columns.map((c) => lt(c.label, lang)).join(" · ")}
        </div>
      )}
      {q.type === "panel" && (
        <ol className="questions nested">
          {q.questions.map((c, ci) => (
            <QuestionRow key={c.id} q={c as Question} index={ci} count={q.questions.length} parent={q.id} />
          ))}
        </ol>
      )}
      {q.type === "dynamic_panel" && (
        <ol className="questions nested">
          {q.template.map((c, ci) => (
            <QuestionRow key={c.id} q={c as Question} index={ci} count={q.template.length} parent={q.id} />
          ))}
        </ol>
      )}
    </li>
  );
}
