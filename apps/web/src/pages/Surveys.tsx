import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { errorText, tool, type SurveyRow } from "../api";
import { useCan } from "../auth";
import { fmtDate } from "../util";
import { Archive, ArchiveRestore, ClipboardList, CopyPlus, FileJson, Plus, Trash2 } from "lucide-react";
import { EmptyState, Skeleton } from "../components/ui";

const FILTERS = ["active", "draft", "open", "closed", "archived"] as const;
type Filter = (typeof FILTERS)[number];

export function Surveys() {
  const canEdit = useCan("editor");
  const canDelete = useCan("admin");
  const nav = useNavigate();
  const [rows, setRows] = useState<SurveyRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [filter, setFilter] = useState<Filter>("active");
  const [q, setQ] = useState("");
  const [error, setError] = useState("");
  const [title, setTitle] = useState("");
  const [json, setJson] = useState<string | null>(null);
  const { hash } = useLocation();
  const titleInput = useRef<HTMLInputElement>(null);

  // Home and the sidebar link here with #new (focus the title) or #json (paste survey JSON).
  useEffect(() => {
    if (hash === "#json") setJson((j) => j ?? "");
    else if (hash === "#new") {
      setJson(null);
      requestAnimationFrame(() => titleInput.current?.focus());
    }
  }, [hash]);

  const load = async () => {
    setRows(await tool<SurveyRow[]>("list_surveys", { includeArchived: true }));
    setLoaded(true);
  };
  useEffect(() => {
    load().catch((e) => (setError(errorText(e)), setLoaded(true)));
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
        <div>
          <h1>Surveys</h1>
          <p>Design, publish and analyse your questionnaires.</p>
        </div>
        <input className="search" type="search" placeholder="Search surveys" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search surveys" />
      </div>
      {canEdit && <NewSurvey title={title} setTitle={setTitle} json={json} setJson={setJson} create={create} input={titleInput} />}
      <div className="list-tools">
      <div className="tabs" role="tablist">
        {FILTERS.map((f) => (
          <button key={f} role="tab" aria-selected={filter === f} className={filter === f ? "tab on" : "tab"} onClick={() => setFilter(f)}>
            {f} <span className="count">{counts[f]}</span>
          </button>
        ))}
      </div>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <table className="table survey-table" aria-label="Surveys">
        <thead>
          <tr>
            <th>Title</th>
            <th>Status</th>
            <th className="hide-sm hide-md">Revision</th>
            <th className="hide-sm hide-md">Published</th>
            <th className="hide-sm">Updated</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id}>
              <td>
                <div className="row-title">
                  <span className="row-icon hide-sm" aria-hidden="true">
                    <ClipboardList size={18} strokeWidth={1.8} />
                  </span>
                  <div>
                    <Link to={`/surveys/${r.id}`} className="title-link">
                      {r.title}
                    </Link>
                    <div className="muted small mono">{r.id}</div>
                  </div>
                </div>
              </td>
              <td>
                <span className={`pill pill-${r.status}`}>{r.status}</span>
              </td>
              <td className="hide-sm hide-md">{r.revision}</td>
              <td className="hide-sm hide-md">{r.publishedVersion ? `v${r.publishedVersion}` : <span className="muted">–</span>}</td>
              <td className="hide-sm">{fmtDate(r.updatedAt)}</td>
              <td className="actions">
                {canEdit && (
                  <button className="ghost small" onClick={() => act(() => tool("duplicate_survey", { surveyId: r.id }))} title="Duplicate: make a copy as a new draft">
                    <CopyPlus size={15} aria-hidden="true" />
                    <span className="act-label">Duplicate</span>
                  </button>
                )}
                {canEdit &&
                  (r.status === "archived" ? (
                    <button className="ghost small" title="Unarchive" onClick={() => act(() => tool("set_survey_status", { surveyId: r.id, status: r.publishedVersion ? "closed" : "draft" }))}>
                      <ArchiveRestore size={15} aria-hidden="true" />
                      <span className="act-label">Unarchive</span>
                    </button>
                  ) : (
                    <button className="ghost small" title="Archive" onClick={() => act(() => tool("set_survey_status", { surveyId: r.id, status: "archived" }))}>
                      <Archive size={15} aria-hidden="true" />
                      <span className="act-label">Archive</span>
                    </button>
                  ))}
                {canDelete && (
                  <button
                    className="ghost small danger"
                    title="Delete"
                    onClick={() => confirm(`Delete "${r.title}" with all its responses? This can't be undone.`) && act(() => tool("delete_survey", { surveyId: r.id, confirm: true }))}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                    <span className="act-label">Delete</span>
                  </button>
                )}
              </td>
            </tr>
          ))}
          {!loaded && (
            <tr aria-busy="true">
              <td colSpan={6}>
                <div className="stack" role="status" aria-label="Loading surveys">
                  {[70, 52, 61].map((w, i) => (
                    <div key={i} className="row">
                      <Skeleton w={36} h={36} r={10} />
                      <div className="stack-tight grow">
                        <Skeleton w={`${w}%`} />
                        <Skeleton w="22%" h={10} />
                      </div>
                    </div>
                  ))}
                </div>
              </td>
            </tr>
          )}
          {loaded && !shown.length && (
            <tr>
              <td colSpan={6} className="center">
                <EmptyState icon={ClipboardList} title="No surveys here yet.">
                  {q ? "Nothing matches your search." : canEdit ? "Give your first survey a title above, or paste survey JSON. Coding agents can create one over MCP too." : "Surveys your team creates will show up here."}
                </EmptyState>
              </td>
            </tr>
          )}
        </tbody>
      </table>

    </div>
  );
}

/** The create bar: a title, or pasted survey JSON. */
function NewSurvey({ title, setTitle, json, setJson, create, input }: { title: string; setTitle: (v: string) => void; json: string | null; setJson: (v: string | null) => void; create: (e: FormEvent) => void; input: React.RefObject<HTMLInputElement | null> }) {
  return (
    <form className="card create-bar" onSubmit={create} aria-label="New survey">
      <h2>
        <Plus size={18} aria-hidden="true" />
        New survey
      </h2>
      {json === null ? (
        <div className="row">
          <input ref={input} placeholder="Survey title" required value={title} onChange={(e) => setTitle(e.target.value)} aria-label="New survey title" />
          <button className="primary">Create</button>
          <button type="button" className="ghost" onClick={() => setJson("")}>
            <FileJson size={15} aria-hidden="true" />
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
  );
}
