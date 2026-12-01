import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Link, NavLink, Navigate, Route, Routes, useParams } from "react-router";
import { ApiError, errorText, tool, type EditResult, type SurveyDetail as Detail } from "../api";
import { useCan } from "../auth";
import type { Survey } from "@wexmira/schema";
import { Collect } from "../components/Collect";
import { Dashboard } from "../components/dashboard/Dashboard";
import { Design } from "../components/Design";
import { Export } from "../components/Export";
import { InlineText } from "../components/InlineText";
import { JsonEditor } from "../components/JsonEditor";
import { ThemeTab } from "../components/ThemeTab";
import { ScreensTab } from "../components/ScreensTab";
import { Translations } from "../components/Translations";
import { Versions } from "../components/Versions";
import { Logic } from "../components/Logic";
import { Preview } from "../components/Preview";
import { Responses } from "../components/Responses";
import { Results } from "../components/Results";
import { lt, setLt } from "../util";

interface SurveyCtx {
  detail: Detail;
  lang: string;
  canEdit: boolean;
  /** Run an edit tool on this survey (surveyId and expectedRevision are added) and reload. */
  edit: (name: string, args: Record<string, unknown>) => Promise<boolean>;
  reload: () => Promise<void>;
}

const Ctx = createContext<SurveyCtx | null>(null);
export const useSurvey = () => useContext(Ctx)!;

export function SurveyDetail() {
  const { id } = useParams();
  const canEdit = useCan("editor");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showProblems, setShowProblems] = useState(false);
  const [versionNote, setVersionNote] = useState("");
  // Undo/redo: whole drafts before each of this session's edits (ops are pure, so a step back is the previous document).
  const [past, setPast] = useState<Survey[]>([]);
  const [future, setFuture] = useState<Survey[]>([]);

  const reload = useCallback(async () => {
    setDetail(await tool<Detail>("get_survey", { surveyId: id }));
  }, [id]);

  useEffect(() => {
    reload().catch((e) => setError(errorText(e)));
  }, [reload]);

  const call = useCallback(
    async (name: string, args: Record<string, unknown>) => {
      setError("");
      setNotice("");
      try {
        await tool<EditResult>(name, { surveyId: id, expectedRevision: detail?.revision, ...args });
        await reload();
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          await reload();
          setPast([]);
          setFuture([]);
          setError("Someone else changed this survey (perhaps an agent over MCP). It has been reloaded; please make your change again.");
        } else setError(errorText(e));
        return false;
      }
    },
    [id, detail?.revision, reload],
  );

  const edit = useCallback(
    async (name: string, args: Record<string, unknown>) => {
      const before = detail?.survey;
      const ok = await call(name, args);
      if (ok && before) {
        setPast((p) => [...p.slice(-49), before]);
        setFuture([]);
      }
      return ok;
    },
    [call, detail?.survey],
  );

  const undo = useCallback(async () => {
    const prev = past[past.length - 1];
    if (!prev || !detail) return;
    if (await call("replace_survey", { survey: prev })) {
      setPast((p) => p.slice(0, -1));
      setFuture((f) => [detail.survey, ...f]);
    }
  }, [past, detail, call]);
  const redo = useCallback(async () => {
    const next = future[0];
    if (!next || !detail) return;
    if (await call("replace_survey", { survey: next })) {
      setFuture((f) => f.slice(1));
      setPast((p) => [...p, detail.survey]);
    }
  }, [future, detail, call]);

  // Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y) outside text fields.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (!(e.ctrlKey || e.metaKey) || el.closest("input, textarea, select, [contenteditable]")) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        void undo();
      } else if (k === "y" || (k === "z" && e.shiftKey)) {
        e.preventDefault();
        void redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  const run = async (name: string, args: Record<string, unknown>, done: string) => {
    setError("");
    try {
      await tool(name, { surveyId: id, ...args });
      await reload();
      setNotice(done);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  };
  const withNote = () => (versionNote.trim() ? { note: versionNote.trim() } : {});

  if (!detail) return error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>;
  const s = detail.survey;
  const lang = s.defaultLanguage ?? "en";

  return (
    <Ctx.Provider value={{ detail, lang, canEdit, edit, reload }}>
      <div className="crumbs">
        <Link to="/surveys">Surveys</Link> / <span className="mono">{detail.id}</span>
      </div>
      <div className="survey-head">
        <div>
          <h1>
            <InlineText value={lt(s.title, lang)} label="Survey title" disabled={!canEdit} onSave={(v) => edit("update_survey_settings", { title: setLt(s.title, lang, v, lang) })} />
          </h1>
          <div className="meta">
            {detail.status === "draft" && detail.publishedVersion !== null ? <span className="pill pill-draft">unpublished</span> : <span className={`pill pill-${detail.status}`}>{detail.status}</span>}
            <span title="Every edit is saved to the draft">draft revision {detail.revision}</span>
            <span>{detail.liveVersion ? `live v${detail.liveVersion}` : detail.publishedVersion ? `last live v${detail.publishedVersion}` : "not published"}</span>
            {detail.unpublishedChanges && (
              <Link className="pill pill-changes" to={`/surveys/${encodeURIComponent(detail.id)}/versions?from=live&to=draft`} title="The draft differs from the live version: see what changed">
                unpublished changes
              </Link>
            )}
            {detail.draftSavedAt && detail.draftSavedRevision === detail.revision && <span className="muted small">draft saved</span>}
            <span>
              {s.pages.length} pages · {s.pages.reduce((n, p) => n + p.questions.length, 0)} questions
            </span>
            {detail.errors.length + detail.warnings.length > 0 && (
              <button className={`linkish ${detail.errors.length ? "bad" : "warn"}`} onClick={() => setShowProblems(!showProblems)}>
                {detail.errors.length} errors, {detail.warnings.length} warnings
              </button>
            )}
            {detail.errors.length === 0 && <span className="ok">✓ valid</span>}
          </div>
        </div>
        {canEdit && (
          <div className="row">
            <button className="ghost" disabled={!past.length} onClick={() => void undo()} title="Undo (Ctrl+Z)" aria-label="Undo">
              ↶ Undo
            </button>
            <button className="ghost" disabled={!future.length} onClick={() => void redo()} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
              ↷ Redo
            </button>
            <input className="version-note" placeholder="Note (optional)" value={versionNote} maxLength={500} onChange={(e) => setVersionNote(e.target.value)} aria-label="Version note" title="Saved with Save draft or Publish, shown in the version history" />
            <button title="Every edit is already saved; this marks a checkpoint with the note" onClick={async () => (await run("save_draft", withNote(), "Draft saved. Respondents still get the live version.")) && setVersionNote("")}>
              Save draft
            </button>
            <button
              className="primary"
              disabled={detail.errors.length > 0}
              title={detail.errors.length ? "Fix the errors first" : "Freeze this draft as a new version and make it live"}
              onClick={async () => (await run("publish_survey", withNote(), "Published. New responses use this version.")) && setVersionNote("")}
            >
              Publish{detail.publishedVersion ? " new version" : ""}
            </button>
            {detail.publishedVersion !== null && detail.status !== "open" && (
              <button onClick={() => run("set_survey_status", { status: "open" }, "The survey is open for responses.")}>Open</button>
            )}
            {detail.status === "open" && <button onClick={() => run("set_survey_status", { status: "closed" }, "Closed: no new responses.")}>Close</button>}
          </div>
        )}
      </div>
      <p className="share small">
        Paper questionnaire (PDF):{" "}
        {(s.languages?.length ? s.languages : [lang]).map((l) => (
          <a key={l} className="pdf-link" href={`/api/surveys/${encodeURIComponent(detail.id)}/pdf?kind=blank&draft=1&language=${l}`}>
            {l}
          </a>
        ))}
      </p>
      {detail.status === "open" && (
        <p className="share">
          Respondent link: <a href={`/s/${detail.id}`}>{`${location.origin}/s/${detail.id}`}</a>
        </p>
      )}
      {showProblems && (
        <ul className="problems">
          {[...detail.errors.map((p) => ({ ...p, level: "error" })), ...detail.warnings.map((p) => ({ ...p, level: "warning" }))].map((p, i) => (
            <li key={i} className={p.level}>
              <b>{p.level}</b> <span className="mono">{p.path}</span> {p.message}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && <p className="success">{notice}</p>}
      <nav className="tabs">
        {[
          ["design", "Design"],
          ["logic", "Logic & quotas"],
          ["theme", "Theme"],
          ["screens", "Screens"],
          ["translations", "Translations"],
          ["json", "JSON"],
          ["preview", "Preview"],
          ["versions", "Versions"],
          ["collect", "Collect"],
          ["responses", "Responses"],
          ["results", "Results"],
          ["dashboard", "Dashboard"],
          ["export", "Export"],
        ].map(([to, label]) => (
          <NavLink key={to} to={`/surveys/${encodeURIComponent(detail.id)}/${to}`} className={({ isActive }) => (isActive ? "tab on" : "tab")}>
            {label}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route index element={<Navigate to="design" replace />} />
        <Route path="design" element={<Design />} />
        <Route path="logic" element={<Logic />} />
        <Route path="theme" element={<ThemeTab />} />
        <Route path="screens" element={<ScreensTab />} />
        <Route path="translations" element={<Translations />} />
        <Route path="json" element={<JsonEditor />} />
        <Route path="preview" element={<Preview />} />
        <Route path="versions" element={<Versions />} />
        <Route path="collect" element={<Collect />} />
        <Route path="responses" element={<Responses />} />
        <Route path="results" element={<Results />} />
        <Route path="dashboard" element={<Dashboard />} />
        <Route path="export" element={<Export />} />
      </Routes>
    </Ctx.Provider>
  );
}
