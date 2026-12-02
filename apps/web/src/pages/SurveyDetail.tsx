import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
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
import { PrivacyTab } from "../components/PrivacyTab";
import { lt, setLt } from "../util";
import { Check, CircleAlert, Copy, ExternalLink, FileDown, Redo2, Save, Send, Undo2 } from "lucide-react";
import { SURVEY_TABS, useCrumbLabel } from "../components/Shell";
import { PageSkeleton, useToast } from "../components/ui";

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
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const [versionNote, setVersionNote] = useState("");
  // Undo/redo: whole drafts before each of this session's edits (ops are pure, so a step back is the previous document).
  const [past, setPast] = useState<Survey[]>([]);
  const [future, setFuture] = useState<Survey[]>([]);

  // The newest revision this page knows of, and a queue that runs edits one after another: an edit made while the
  // previous one is still saving (type, then import a file at once) must not send the old revision and get a 409.
  const revision = useRef<number | undefined>(undefined);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const reload = useCallback(async () => {
    const d = await tool<Detail>("get_survey", { surveyId: id });
    revision.current = d.revision;
    setDetail(d);
  }, [id]);

  useEffect(() => {
    reload().catch((e) => setError(errorText(e)));
  }, [reload]);

  const call = useCallback(
    (name: string, args: Record<string, unknown>) => {
      const run = async () => {
        setError("");
        try {
          const r = await tool<EditResult>(name, { surveyId: id, expectedRevision: revision.current, ...args });
          if (typeof r?.revision === "number") revision.current = r.revision;
          await reload();
          return true;
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) {
            await reload().catch(() => {});
            setPast([]);
            setFuture([]);
            setError("Someone else changed this survey (perhaps an agent over MCP). It has been reloaded; please make your change again.");
          } else setError(errorText(e));
          return false;
        }
      };
      const next = queue.current.then(run);
      queue.current = next;
      return next;
    },
    [id, reload],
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
      toast(done);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  };
  const withNote = () => (versionNote.trim() ? { note: versionNote.trim() } : {});

  const title = detail ? lt(detail.survey.title, detail.survey.defaultLanguage ?? "en") : null;
  useCrumbLabel(`survey:${id}`, title || null);

  if (!detail) return error ? <p className="error">{error}</p> : <PageSkeleton label="Loading survey…" />;
  const s = detail.survey;
  const lang = s.defaultLanguage ?? "en";
  const link = `${location.origin}/s/${detail.id}`;
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      toast("Respondent link copied.");
    } catch {
      toast("Could not copy: select the link and copy it by hand.", "info");
    }
  };

  return (
    <Ctx.Provider value={{ detail, lang, canEdit, edit, reload }}>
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
              <button className={`linkish ${detail.errors.length ? "bad" : "warn"}`} onClick={() => setShowProblems(!showProblems)} aria-expanded={showProblems}>
                <CircleAlert size={14} aria-hidden="true" style={{ verticalAlign: "-2px", marginRight: 4 }} />
                {detail.errors.length} errors, {detail.warnings.length} warnings
              </button>
            )}
            {detail.errors.length === 0 && (
              <span className="ok">
                <Check size={14} aria-hidden="true" /> valid
              </span>
            )}
            <span className="mono small">{detail.id}</span>
          </div>
        </div>
        {canEdit && (
          <div className="head-actions">
            <button className="icon-btn" disabled={!past.length} onClick={() => void undo()} title="Undo (Ctrl+Z)" aria-label="Undo">
              <Undo2 size={18} />
            </button>
            <button className="icon-btn" disabled={!future.length} onClick={() => void redo()} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
              <Redo2 size={18} />
            </button>
            <span className="head-sep" aria-hidden="true" />
            <input className="version-note" placeholder="Note (optional)" value={versionNote} maxLength={500} onChange={(e) => setVersionNote(e.target.value)} aria-label="Version note" title="Saved with Save draft or Publish, shown in the version history" />
            <button title="Every edit is already saved; this marks a checkpoint with the note" onClick={async () => (await run("save_draft", withNote(), "Draft saved. Respondents still get the live version.")) && setVersionNote("")}>
              <Save size={15} aria-hidden="true" />
              Save draft
            </button>
            <button
              className="primary"
              disabled={detail.errors.length > 0}
              title={detail.errors.length ? "Fix the errors first" : "Freeze this draft as a new version and make it live"}
              onClick={async () => (await run("publish_survey", withNote(), "Published. New responses use this version.")) && setVersionNote("")}
            >
              <Send size={15} aria-hidden="true" />
              Publish{detail.publishedVersion ? " new version" : ""}
            </button>
            {detail.publishedVersion !== null && detail.status !== "open" && (
              <button onClick={() => run("set_survey_status", { status: "open" }, "The survey is open for responses.")}>Open</button>
            )}
            {detail.status === "open" && <button onClick={() => run("set_survey_status", { status: "closed" }, "Closed: no new responses.")}>Close</button>}
          </div>
        )}
      </div>
      <div className="share">
        {detail.status === "open" && (
          <>
            <span>Respondent link:</span>
            <span className="share-link">
              <a href={`/s/${detail.id}`}>{link}</a>
              <button type="button" className="icon-btn" onClick={() => void copyLink()} aria-label="Copy respondent link" title="Copy link">
                {copied ? <Check size={14} /> : <Copy size={14} />}
              </button>
              <a className="icon-btn" href={`/s/${detail.id}`} target="_blank" rel="noreferrer" aria-label="Open the survey in a new tab" title="Open in a new tab" style={{ display: "inline-grid", placeItems: "center", width: 26, height: 26 }}>
                <ExternalLink size={14} />
              </a>
            </span>
          </>
        )}
        <span>
          <FileDown size={14} aria-hidden="true" style={{ verticalAlign: "-2px", marginRight: 4 }} />
          Paper questionnaire (PDF):
        </span>
        {(s.languages?.length ? s.languages : [lang]).map((l) => (
          <a key={l} className="pdf-link" href={`/api/surveys/${encodeURIComponent(detail.id)}/pdf?kind=blank&draft=1&language=${l}`}>
            {l}
          </a>
        ))}
      </div>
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
      <nav className="tabs wrap" aria-label="Survey sections">
        {SURVEY_TABS.map(([to, label]) => [
          // Build tabs, then collecting and analysing.
          to === "collect" && <span key="sep" className="tab-sep" aria-hidden="true" />,
          <NavLink key={to} to={`/surveys/${encodeURIComponent(detail.id)}/${to}`} className={({ isActive }) => (isActive ? "tab on" : "tab")}>
            {label}
          </NavLink>,
        ])}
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
        <Route path="privacy" element={<PrivacyTab />} />
      </Routes>
    </Ctx.Provider>
  );
}
