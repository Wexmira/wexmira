import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { errorText, tool, type SurveyRow } from "../api";
import { useCan } from "../auth";
import { fmtDate } from "../util";

const FILTERS = ["active", "draft", "open", "closed", "archived"] as const;
type Filter = (typeof FILTERS)[number];

export function Surveys() {
  const canEdit = useCan("editor");
  const canDelete = useCan("admin");
  const nav = useNavigate();
  const [rows, setRows] = useState<SurveyRow[]>([]);
  const [filter, setFilter] = useState<Filter>("active");
  const [q, setQ] = useState("");
  const [error, setError] = useState("");
  const [title, setTitle] = useState("");
  const [json, setJson] = useState<string | null>(null);

  const load = async () => setRows(await tool<SurveyRow[]>("list_surveys", { includeArchived: true }));
  useEffect(() => {
    load().catch((e) => setError(errorText(e)));
  }, []);

  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      let args: Record<string, unknown> = { title };
      if (json !== null) {
        try {
          args = { survey: JSON.parse(json) };
        } catch {
          throw new Error("That is not valid JSON.");
        }
      }
      const row = await tool<{ id: string }>("create_survey", args);
      nav(`/surveys/${row.id}`);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { active: 0, draft: 0, open: 0, closed: 0, archived: 0 };
    for (const r of rows) {
      c[r.status]++;
      if (r.status !== "archived") c.active++;
    }
    return c;
  }, [rows]);

  const shown = rows.filter((r) => (filter === "active" ? r.status !== "archived" : r.status === filter) && (!q || `${r.title} ${r.id}`.toLowerCase().includes(q.toLowerCase())));

  return (
    <div>
      <div className="page-head">
        <h1>Surveys</h1>
        <input className="search" type="search" placeholder="Search surveys" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search surveys" />
      </div>
      <div className="tabs" role="tablist">
        {FILTERS.map((f) => (
          <button key={f} role="tab" aria-selected={filter === f} className={filter === f ? "tab on" : "tab"} onClick={() => setFilter(f)}>
            {f} <span className="count">{counts[f]}</span>
          </button>
        ))}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <table className="table" aria-label="Surveys">
        <thead>
          <tr>
            <th>Title</th>
            <th>Status</th>
            <th className="hide-sm">Revision</th>
            <th className="hide-sm">Published</th>
            <th className="hide-sm">Updated</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id}>
              <td>
                <Link to={`/surveys/${r.id}`} className="title-link">
                  {r.title}
                </Link>
                <div className="muted small mono">{r.id}</div>
              </td>
              <td>
                <span className={`pill pill-${r.status}`}>{r.status}</span>
              </td>
              <td className="hide-sm">{r.revision}</td>
              <td className="hide-sm">{r.publishedVersion ? `v${r.publishedVersion}` : <span className="muted">–</span>}</td>
              <td className="hide-sm">{fmtDate(r.updatedAt)}</td>
              <td className="actions">
                {canEdit && (
                  <button className="ghost" onClick={() => act(() => tool("duplicate_survey", { surveyId: r.id }))}>
                    Duplicate
                  </button>
                )}
                {canEdit &&
                  (r.status === "archived" ? (
                    <button className="ghost" onClick={() => act(() => tool("set_survey_status", { surveyId: r.id, status: r.publishedVersion ? "closed" : "draft" }))}>
                      Unarchive
                    </button>
                  ) : (
                    <button className="ghost" onClick={() => act(() => tool("set_survey_status", { surveyId: r.id, status: "archived" }))}>
                      Archive
                    </button>
                  ))}
                {canDelete && (
                  <button
                    className="ghost danger"
                    onClick={() => confirm(`Delete "${r.title}" with all its responses? This can't be undone.`) && act(() => tool("delete_survey", { surveyId: r.id, confirm: true }))}
                  >
                    Delete
                  </button>
                )}
              </td>
            </tr>
          ))}
          {!shown.length && (
            <tr>
              <td colSpan={6} className="muted center">
                No surveys here yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {canEdit && (
        <form className="card stack" onSubmit={create} aria-label="New survey">
          <h2>New survey</h2>
          {json === null ? (
            <div className="row">
              <input placeholder="Survey title" required value={title} onChange={(e) => setTitle(e.target.value)} aria-label="New survey title" />
              <button className="primary">Create</button>
              <button type="button" className="ghost" onClick={() => setJson("")}>
                Paste survey JSON instead
              </button>
            </div>
          ) : (
            <>
              <textarea rows={8} className="mono" placeholder='{"schemaVersion": 1, "title": "…", "pages": [ … ]}' value={json} onChange={(e) => setJson(e.target.value)} aria-label="Survey JSON" />
              <div className="row">
                <button className="primary">Create from JSON</button>
                <button type="button" className="ghost" onClick={() => setJson(null)}>
                  Use a title instead
                </button>
              </div>
            </>
          )}
        </form>
      )}
    </div>
  );
}
