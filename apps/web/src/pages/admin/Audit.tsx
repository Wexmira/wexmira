/** The audit log: who did what and when, with filters and paging. */
import { Fragment, useState } from "react";
import { api } from "../../api";
import { Messages, useLoad } from "../../components/email/shared";
import { fmtDate } from "../../util";

interface Page {
  total: number;
  entries: { id: number; at: string; actor: string; action: string; target: string | null; detail: unknown }[];
  actions: string[];
}
const PAGE = 50;

export function Audit() {
  const [f, setF] = useState({ action: "", search: "", since: "", until: "" });
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const qs = () => {
    const p = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (f.action) p.set("action", f.action);
    if (f.search) p.set("search", f.search);
    if (f.since) p.set("since", new Date(f.since).toISOString());
    if (f.until) p.set("until", new Date(`${f.until}T23:59:59.999`).toISOString());
    return p.toString();
  };
  const page = useLoad(() => api<Page>("GET", `/api/admin/audit?${qs()}`), [f.action, f.search, f.since, f.until, offset], { total: 0, entries: [], actions: [] });
  const set = (k: keyof typeof f, v: string) => {
    setOffset(0);
    setF({ ...f, [k]: v });
  };
  return (
    <div>
      <h1>Audit log</h1>
      <p className="muted">Every change made through the web app, the API and MCP: publishing, settings, users, tokens, deletions, email and database actions.</p>
      <div className="filters">
        <select value={f.action} onChange={(e) => set("action", e.target.value)} aria-label="Action">
          <option value="">all actions</option>
          {page.data.actions.map((a) => (
            <option key={a} value={a}>
              {a.replace(/_/g, " ")}
            </option>
          ))}
        </select>
        <input type="search" placeholder="Search who or what" value={f.search} onChange={(e) => set("search", e.target.value)} aria-label="Search the audit log" />
        <label className="small">
          From <input type="date" value={f.since} onChange={(e) => set("since", e.target.value)} aria-label="From date" />
        </label>
        <label className="small">
          To <input type="date" value={f.until} onChange={(e) => set("until", e.target.value)} aria-label="To date" />
        </label>
        <span className="muted small">{page.data.total} entries</span>
      </div>
      <Messages error={page.error} />
      <div className="table-scroll">
        <table className="table compact" aria-label="Audit log">
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>Action</th>
              <th>Target</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {page.data.entries.map((e) => (
              <Fragment key={e.id}>
                <tr>
                  <td className="small">{fmtDate(e.at)}</td>
                  <td className="small">{e.actor}</td>
                  <td>{e.action.replace(/_/g, " ")}</td>
                  <td className="mono small cell" title={e.target ?? ""}>
                    {e.target}
                  </td>
                  <td className="actions">
                    {e.detail !== null && (
                      <button className="ghost small" onClick={() => setOpen(open === e.id ? null : e.id)} aria-expanded={open === e.id}>
                        Details
                      </button>
                    )}
                  </td>
                </tr>
                {open === e.id && (
                  <tr>
                    <td colSpan={5}>
                      <pre>{JSON.stringify(e.detail, null, 2)}</pre>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
            {!page.data.entries.length && (
              <tr>
                <td colSpan={5} className="muted center">
                  Nothing matches.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="row pager">
        <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
          ← Newer
        </button>
        <span className="muted small">{page.data.total ? `${offset + 1}–${Math.min(offset + page.data.entries.length, page.data.total)} of ${page.data.total}` : ""}</span>
        <button disabled={offset + PAGE >= page.data.total} onClick={() => setOffset(offset + PAGE)}>
          Older →
        </button>
      </div>
    </div>
  );
}
