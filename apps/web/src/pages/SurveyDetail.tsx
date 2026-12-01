import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Link, NavLink, Navigate, Route, Routes, useParams } from "react-router";
import { ApiError, errorText, tool, type EditResult, type SurveyDetail as Detail } from "../api";
import { useCan } from "../auth";
import { Collect } from "../components/Collect";
import { Design } from "../components/Design";
import { Export } from "../components/Export";
import { InlineText } from "../components/InlineText";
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

  const reload = useCallback(async () => {
    setDetail(await tool<Detail>("get_survey", { surveyId: id }));
  }, [id]);

  useEffect(() => {
    reload().catch((e) => setError(errorText(e)));
  }, [reload]);

  const edit = useCallback(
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
          setError("Someone else changed this survey (perhaps an agent over MCP). It has been reloaded; please make your change again.");
        } else setError(errorText(e));
        return false;
      }
    },
    [id, detail?.revision, reload],
  );

  const run = async (name: string, args: Record<string, unknown>, done: string) => {
    setError("");
    try {
      await tool(name, { surveyId: id, ...args });
      await reload();
      setNotice(done);
    } catch (e) {
      setError(errorText(e));
    }
  };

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
            <span className={`pill pill-${detail.status}`}>{detail.status}</span>
            <span>revision {detail.revision}</span>
            <span>{detail.publishedVersion ? `published v${detail.publishedVersion}` : "not published"}</span>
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
            <button className="primary" disabled={detail.errors.length > 0} title={detail.errors.length ? "Fix the errors first" : "Freeze this draft as a new version"} onClick={() => run("publish_survey", {}, "Published. New responses use this version.")}>
              Publish{detail.publishedVersion ? " new version" : ""}
            </button>
            {detail.publishedVersion !== null && detail.status !== "open" && (
              <button onClick={() => run("set_survey_status", { status: "open" }, "The survey is open for responses.")}>Open</button>
            )}
            {detail.status === "open" && <button onClick={() => run("set_survey_status", { status: "closed" }, "Closed: no new responses.")}>Close</button>}
          </div>
        )}
      </div>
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
          ["preview", "Preview"],
          ["collect", "Collect"],
          ["responses", "Responses"],
          ["results", "Results"],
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
        <Route path="preview" element={<Preview />} />
        <Route path="collect" element={<Collect />} />
        <Route path="responses" element={<Responses />} />
        <Route path="results" element={<Results />} />
        <Route path="export" element={<Export />} />
      </Routes>
    </Ctx.Provider>
  );
}
