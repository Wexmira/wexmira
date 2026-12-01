/**
 * The survey's structure: welcome page, pages with their questions and
 * options, and end pages. Editors can change titles, texts, options and
 * required flags, add, move, duplicate and remove questions and pages.
 * Every change is one Wexmira tool call (the same as over MCP).
 * Creator layout: toolbox (every type, click or drag), the canvas (select a
 * question or page, drag to move) and a property panel with every field.
 */
import { createContext, useContext, useEffect, useState } from "react";
import { QUESTION_TYPES, ops, rankingInstruction, rankingLimits, type Option, type Page, type Question, type QuestionType, type Survey } from "@wexmira/schema";
import { useSurvey } from "../pages/SurveyDetail";
import { conditionText, freeId, lt, setLt } from "../util";
import { InlineText } from "./InlineText";
import { Properties, type Selection } from "./creator/Properties";
import { DRAG_QUESTION, DRAG_TYPE, TYPE_LABELS, Toolbox } from "./creator/Toolbox";

const NEW_TYPES = QUESTION_TYPES.map((type) => ({ type, label: TYPE_LABELS[type] }));

function newQuestion(survey: Survey, type: string, title: string): Question {
  return ops.questionTemplate(survey, type as QuestionType, { title });
}

/** Selection and drag-and-drop shared by the canvas, toolbox and property panel. */
interface CreatorCtx {
  selected: Selection;
  select: (s: Selection) => void;
  /** Drop a toolbox type or a dragged question into a container at an index. */
  drop: (e: React.DragEvent, containerId: string, index?: number) => void;
}
const CreatorContext = createContext<CreatorCtx>({ selected: null, select: () => {}, drop: () => {} });

const NOT_ANSWERABLE = new Set(["statement", "image", "panel", "expression"]);

export function Design() {
  const { detail, lang, canEdit, edit } = useSurvey();
  const s = detail.survey;
  const T = (v: Parameters<typeof lt>[0]) => lt(v, lang);
  const S = (old: Parameters<typeof lt>[0], v: string) => setLt(old, lang, v, s.defaultLanguage ?? "en");
  const [selected, setSelected] = useState<Selection>(null);

  // Where a clicked toolbox type goes: the selected panel, after the selected question, the selected page, else the last page.
  const target = (): { container: string; index?: number } => {
    if (selected?.kind === "page" && s.pages.some((p) => p.id === selected.id)) return { container: selected.id };
    if (selected?.kind === "question") {
      for (const p of s.pages)
        for (const [i, q] of p.questions.entries()) {
          if (q.id === selected.id) return q.type === "panel" || q.type === "dynamic_panel" ? { container: q.id } : { container: p.id, index: i + 1 };
          const kids = q.type === "panel" ? q.questions : q.type === "dynamic_panel" ? q.template : [];
          const k = kids.findIndex((c) => c.id === selected.id);
          if (k >= 0) return { container: q.id, index: k + 1 };
        }
    }
    return { container: s.pages[s.pages.length - 1]!.id };
  };
  const add = async (type: QuestionType, container: string, index?: number) => {
    const q = newQuestion(s, type, TYPE_LABELS[type]);
    if (await edit("add_question", { pageId: container, question: q, ...(index !== undefined ? { index } : {}) })) setSelected({ kind: "question", id: q.id });
  };
  const drop = (e: React.DragEvent, containerId: string, index?: number) => {
    e.preventDefault();
    e.stopPropagation();
    const type = e.dataTransfer.getData(DRAG_TYPE);
    const moving = e.dataTransfer.getData(DRAG_QUESTION);
    if (type) void add(type as QuestionType, containerId, index);
    else if (moving && moving !== containerId) void edit("move_question", { questionId: moving, toPageId: containerId, ...(index !== undefined ? { index } : {}) });
  };
  const t = target();

  return (
    <CreatorContext.Provider value={{ selected, select: setSelected, drop }}>
      <div className={`creator ${canEdit ? "" : "creator-view"}`}>
        {canEdit && <Toolbox target={t.container} onAdd={(type) => void add(type, t.container, t.index)} />}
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
        <Properties selected={selected} onSelect={setSelected} />
      </div>
    </CreatorContext.Provider>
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
  const { selected, select, drop } = useContext(CreatorContext);
  return (
    <section
      className={`card page-card ${selected?.kind === "page" && selected.id === page.id ? "selected" : ""}`}
      aria-label={`Page ${page.id}`}
      onDragOver={(e) => canEdit && e.preventDefault()}
      onDrop={(e) => canEdit && drop(e, page.id)}
    >
      <div className="card-head">
        <button type="button" className="ghost small" aria-label={`Properties of page ${page.id}`} title="Page properties" onClick={() => select({ kind: "page", id: page.id })}>
          ⚙
        </button>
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
        {canEdit && <DropSlot container={page.id} index={page.questions.length} />}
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
  const { selected, select, drop } = useContext(CreatorContext);
  const isSel = selected?.kind === "question" && selected.id === q.id;
  const container = q.type === "panel" || q.type === "dynamic_panel";

  return (
    <li
      className={`question ${isSel ? "selected" : ""}`}
      aria-label={`Question ${q.id}`}
      draggable={canEdit}
      onDragStart={(e) => {
        e.stopPropagation();
        e.dataTransfer.setData(DRAG_QUESTION, q.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      onDragOver={(e) => canEdit && e.preventDefault()}
      onDrop={(e) => canEdit && drop(e, parent, index)}
      onClick={(e) => {
        const el = e.target as HTMLElement;
        if (!el.closest("button, input, select, textarea, a, label")) {
          e.stopPropagation();
          select({ kind: "question", id: q.id });
        }
      }}
    >
      <div className="q-head">
        {canEdit && (
          <span className="grip" aria-hidden title="Drag to move">
            ⋮⋮
          </span>
        )}
        <span className="mono q-id">{q.id}</span>
        <span className={`type type-${q.type}`}>{q.type.replace(/_/g, " ")}</span>
        {"required" in q && q.required && <span className="badge badge-req">required</span>}
        {"showIf" in q && q.showIf && <span className="badge badge-cond">shown if {conditionText(q.showIf)}</span>}
        {"enableIf" in q && q.enableIf && <span className="badge badge-cond">enabled if {conditionText(q.enableIf)}</span>}
        {"requiredIf" in q && q.requiredIf && <span className="badge badge-cond">required if {conditionText(q.requiredIf)}</span>}
        {"randomize" in q && q.randomize && <span className="badge">random order</span>}
        {q.type === "ranking" && <span className="badge">{rankBadge(q, options?.length ?? 0)}</span>}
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
            <button className="ghost small" aria-label={`Properties of ${q.id}`} title="All properties" onClick={() => select({ kind: "question", id: q.id })}>
              ⚙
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
      {q.type === "ranking" && <RankSettings q={q} count={options?.length ?? 0} canEdit={canEdit} patch={patch} />}
      {q.type === "matrix" && (
        <div className="matrix-view small">
          <span className="muted">Rows:</span> {q.rows.map((r) => lt(r.label, lang)).join(" · ")}
          <br />
          <span className="muted">Columns:</span> {q.columns.map((c) => lt(c.label, lang)).join(" · ")}
        </div>
      )}
      {container && (
        <ol className="questions nested" onDragOver={(e) => canEdit && e.preventDefault()} onDrop={(e) => canEdit && drop(e, q.id)}>
          {(q.type === "panel" ? q.questions : q.type === "dynamic_panel" ? q.template : []).map((c, ci, all) => (
            <QuestionRow key={c.id} q={c as Question} index={ci} count={all.length} parent={q.id} />
          ))}
          {canEdit && <DropSlot container={q.id} index={(q.type === "panel" ? q.questions : q.type === "dynamic_panel" ? q.template : []).length} />}
        </ol>
      )}
      {(q.type === "matrix_dropdown" || q.type === "matrix_dynamic") && (
        <div className="matrix-view small">
          {q.type === "matrix_dropdown" && (
            <>
              <span className="muted">Rows:</span> {q.rows.map((r) => lt(r.label, lang)).join(" · ")}
              <br />
            </>
          )}
          <span className="muted">Columns:</span> {q.columns.map((c) => `${lt(c.label, lang)} (${c.cellType.replace("_", " ")})`).join(" · ")}
        </div>
      )}
      {q.type === "multiple_text" && <div className="matrix-view small">{q.items.map((i) => lt(i.label, lang)).join(" · ")}</div>}
    </li>
  );
}

type RankingQ = Extract<Question, { type: "ranking" }>;

const rankBadge = (q: RankingQ, count: number) => {
  const l = rankingLimits(q, count);
  return l.mode === "all" ? `rank all ${l.of}` : l.min === l.max ? `rank top ${l.max}` : `rank ${l.min}-${l.max}`;
};

/** "Rank how many": every item, or the top N (with a minimum), saved as rankMode / rankTop / rankMin. */
function RankSettings({ q, count, canEdit, patch }: { q: RankingQ; count: number; canEdit: boolean; patch: (p: Record<string, unknown>) => unknown }) {
  const l = rankingLimits(q, count);
  const [top, setTop] = useState(String(l.max));
  const [min, setMin] = useState(String(l.min));
  useEffect(() => {
    setTop(String(l.max));
    setMin(String(l.min));
  }, [l.max, l.min]);
  const clamp = (t: string, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number(t)) || lo));
  const saveTop = () => {
    const n = clamp(top, 1, Math.max(1, count));
    if (n === l.max && q.rankTop !== undefined) return setTop(String(n));
    void patch({ rankMode: "top", rankTop: n, rankMin: q.rankMin !== undefined && q.rankMin < n ? q.rankMin : null });
  };
  const saveMin = () => {
    const n = clamp(min, 1, l.max);
    if (n === l.min) return setMin(String(n));
    void patch({ rankMode: "top", rankTop: l.max, rankMin: n === l.max ? null : n });
  };
  const enter = (e: React.KeyboardEvent<HTMLInputElement>) => e.key === "Enter" && (e.target as HTMLInputElement).blur();
  return (
    <div className="rank-settings small" role="group" aria-label={`Rank how many items in ${q.id}`}>
      <label className="row">
        <span className="muted">Rank</span>
        <select
          aria-label={`Ranking mode of ${q.id}`}
          disabled={!canEdit}
          value={l.mode}
          onChange={(e) => void patch(e.target.value === "all" ? { rankMode: null, rankTop: null, rankMin: null } : { rankMode: "top", rankTop: Math.max(1, Math.min(3, count)), rankMin: null })}
        >
          <option value="all">all items</option>
          <option value="top">the top N</option>
        </select>
      </label>
      {l.mode === "top" && (
        <>
          <label className="row">
            <span className="muted">N (most)</span>
            <input type="number" className="num" aria-label={`Top N of ${q.id}`} disabled={!canEdit} min={1} max={Math.max(1, count)} value={top} onChange={(e) => setTop(e.target.value)} onBlur={saveTop} onKeyDown={enter} />
          </label>
          <label className="row">
            <span className="muted">at least</span>
            <input type="number" className="num" aria-label={`Fewest to rank in ${q.id}`} disabled={!canEdit} min={1} max={l.max} value={min} onChange={(e) => setMin(e.target.value)} onBlur={saveMin} onKeyDown={enter} />
          </label>
        </>
      )}
      <span className="muted">Respondents see: “{rankingInstruction("en", l)}”</span>
    </div>
  );
}

/** An empty strip at the end of a page or panel that takes dropped questions. */
function DropSlot({ container, index }: { container: string; index: number }) {
  const { drop } = useContext(CreatorContext);
  const [over, setOver] = useState(false);
  return (
    <li
      className={`drop-slot ${over ? "over" : ""}`}
      aria-hidden
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        drop(e, container, index);
      }}
    >
      Drop here
    </li>
  );
}
