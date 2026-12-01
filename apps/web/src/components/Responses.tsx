/** Responses table with status, version, date and text filters, paging, a detail view, deletion and exports. */
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { allQuestions, displayAnswer, isAnswerable, type AnswerValue } from "@wexmira/schema";
import { errorText, tool, type StoredResponse } from "../api";
import { useSurvey } from "../pages/SurveyDetail";
import { fmtDate, lt } from "../util";
import { Inbox } from "lucide-react";
import { EmptyState } from "./ui";

const STATUSES = ["complete", "partial", "screenout", "quota_full"] as const;
const PAGE = 50;

export function Responses() {
  const { detail, lang, canEdit } = useSurvey();
  const survey = detail.survey;
  const questions = allQuestions(survey).filter(isAnswerable);
  const [status, setStatus] = useState<string[]>(["complete"]);
  const [since, setSince] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<StoredResponse[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [open, setOpen] = useState<StoredResponse | null>(null);
  const [error, setError] = useState("");
  const [params, setParams] = useSearchParams();
  const version = Number(params.get("version")) || null;
  const [byVersion, setByVersion] = useState<Record<string, number>>({});

  const load = async () => {
    setError("");
    try {
      const [list, summary] = await Promise.all([
        tool<StoredResponse[]>("list_responses", { surveyId: detail.id, status, limit: PAGE, offset, ...(since ? { since: new Date(since).toISOString() } : {}), ...(version ? { versions: [version] } : {}) }),
        tool<{ counts: Record<string, number>; byVersion: Record<string, number> }>("response_summary", { surveyId: detail.id }),
      ]);
      setRows(list);
      setCounts(summary.counts);
      setByVersion(summary.byVersion ?? {});
    } catch (e) {
      setError(errorText(e));
    }
  };
  useEffect(() => {
    void load();
  }, [detail.id, status.join(), since, offset, version]);

  const show = (q: (typeof questions)[number], v: unknown) => (v === undefined ? "" : displayAnswer(survey, q, v as AnswerValue, lang));
  const shown = search
    ? rows.filter((r) => [r.id, r.ending ?? "", ...questions.map((q) => show(q, r.answers[q.id])), ...Object.values(r.otherText), ...Object.values(r.hidden)].join(" ").toLowerCase().includes(search.toLowerCase()))
    : rows;
  // With a version filter the per-status counts don't apply: page on what came back.
  const total = version ? offset + rows.length + (rows.length === PAGE ? 1 : 0) : status.reduce((n, s) => n + (counts[s] ?? 0), 0);
  const cols = questions.slice(0, 6);
  const exportUrl = (format: string) => `/api/surveys/${encodeURIComponent(detail.id)}/export?format=${format}&status=${status.join(",")}${version ? `&versions=${version}&version=${version}` : ""}`;

  const remove = async (r: StoredResponse) => {
    if (!confirm("Delete this response permanently? Its quota slot is released.")) return;
    try {
      await tool("delete_response", { responseId: r.id });
      setOpen(null);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div>
      <div className="filters">
        <div className="row wrap" role="group" aria-label="Status filter">
          {STATUSES.map((s) => (
            <label key={s} className={`chip ${status.includes(s) ? "on" : ""}`}>
              <input
                type="checkbox"
                checked={status.includes(s)}
                onChange={(e) => {
                  setOffset(0);
                  setStatus(e.target.checked ? [...status, s] : status.filter((x) => x !== s));
                }}
              />
              {s.replace("_", " ")} <span className="count">{counts[s] ?? 0}</span>
            </label>
          ))}
        </div>
        <label className="small">
          Updated since{" "}
          <input
            type="date"
            value={since}
            onChange={(e) => {
              setOffset(0);
              setSince(e.target.value);
            }}
            aria-label="Updated since"
          />
        </label>
        <label className="small">
          Version{" "}
          <select
            aria-label="Survey version"
            value={version ?? ""}
            onChange={(e) => {
              setOffset(0);
              setParams(e.target.value ? { version: e.target.value } : {});
            }}
          >
            <option value="">all versions</option>
            {Object.keys(byVersion)
              .map(Number)
              .sort((a, b) => b - a)
              .map((v) => (
                <option key={v} value={v}>
                  v{v} ({byVersion[v]})
                </option>
              ))}
          </select>
        </label>
        <input type="search" placeholder="Search answers on this page" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search answers" />
        <span className="spacer" />
        {detail.publishedVersion !== null && (
          <span className="row exports">
            Export
            <a className="button" href={exportUrl("csv")}>
              CSV
            </a>
            <a className="button" href={exportUrl("xlsx")}>
              Excel
            </a>
            <a className="button" href={exportUrl("sav")}>
              SPSS
            </a>
          </span>
        )}
      </div>
      {error && <p className="error">{error}</p>}
      {!status.length && <p className="muted">Choose at least one status.</p>}
      <div className="table-scroll">
        <table className="table" aria-label="Responses">
          <thead>
            <tr>
              <th>Started</th>
              <th>Version</th>
              <th>Status</th>
              <th>Ending</th>
              {cols.map((q) => (
                <th key={q.id} title={lt("title" in q ? q.title : undefined, lang)}>
                  {q.id}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className="clickable" onClick={() => setOpen(r)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setOpen(r)}>
                <td className="nowrap">{fmtDate(r.startedAt)}</td>
                <td className="small">v{r.version}</td>
                <td>
                  <span className={`pill pill-r-${r.status}`}>{r.status.replace("_", " ")}</span>
                </td>
                <td className="mono small">{r.ending ?? "–"}</td>
                {cols.map((q) => (
                  <td key={q.id} className="cell">
                    {show(q, r.answers[q.id])}
                  </td>
                ))}
              </tr>
            ))}
            {!shown.length && (
              <tr>
                <td colSpan={4 + cols.length} className="center">
                  <EmptyState icon={Inbox} title="No responses match.">
                    Responses appear here as people answer. Try other statuses, a wider date or another version.
                  </EmptyState>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="row pager">
        <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
          ← Previous
        </button>
        <span className="muted small">
          {total ? `${offset + 1}–${Math.min(offset + rows.length, total)} of ${total}` : "0 responses"}
        </span>
        <button disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>
          Next →
        </button>
      </div>

      {open && (
        <div className="drawer" role="dialog" aria-label="Response detail">
          <div className="card-head">
            <h3>Response</h3>
            <span className="spacer" />
            <a className="button small" href={`/api/surveys/${encodeURIComponent(detail.id)}/pdf?kind=response&responseId=${encodeURIComponent(open.id)}`}>
              PDF
            </a>
            {canEdit && (
              <button className="ghost danger small" onClick={() => remove(open)}>
                Delete
              </button>
            )}
            <button className="ghost" onClick={() => setOpen(null)} aria-label="Close response">
              ✕
            </button>
          </div>
          <p className="mono small muted">{open.id}</p>
          <p className="small">
            <span className={`pill pill-r-${open.status}`}>{open.status}</span> v{open.version} · started {fmtDate(open.startedAt)} · {open.completedAt ? `finished ${fmtDate(open.completedAt)}` : "not finished"}
            {open.language ? ` · ${open.language}` : ""}
          </p>
          <dl className="answers">
            {questions
              .filter((q) => open.answers[q.id] !== undefined)
              .map((q) => (
                <div key={q.id}>
                  <dt>
                    {lt("title" in q ? q.title : undefined, lang)} <span className="mono small muted">{q.id}</span>
                  </dt>
                  <dd>
                    {show(q, open.answers[q.id])}
                    {open.otherText[q.id] && <i> — {open.otherText[q.id]}</i>}
                    {open.comments[q.id] && <div className="muted small">Comment: {open.comments[q.id]}</div>}
                  </dd>
                </div>
              ))}
          </dl>
          {Object.keys(open.hidden).length > 0 && <Kv title="Hidden fields" data={open.hidden} />}
          {Object.keys(open.variables).length > 0 && <Kv title="Variables" data={open.variables} />}
          {open.quotas.length > 0 && <p className="small">Counts towards quotas: {open.quotas.join(", ")}</p>}
          {open.meta.quiz && (
            <p className="small">
              Quiz: {open.meta.quiz.score} / {open.meta.quiz.maxScore} ({open.meta.quiz.percent}%)
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Kv({ title, data }: { title: string; data: Record<string, unknown> }) {
  return (
    <>
      <h4>{title}</h4>
      <table className="table compact">
        <tbody>
          {Object.entries(data).map(([k, v]) => (
            <tr key={k}>
              <td className="mono">{k}</td>
              <td>{String(v)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
