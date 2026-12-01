/**
 * Read-only links to a saved dashboard: make one (label, optional expiry),
 * see the link once and copy it, list the links with their views, revoke.
 * Anyone with a link sees the dashboard with its layout and can download its
 * PDF, without an account (share_dashboard / list_dashboard_shares /
 * revoke_dashboard_share).
 */
import { useEffect, useState } from "react";
import type { Dashboard } from "@wexmira/schema";
import { errorText, tool } from "../../../api";

interface ShareRow {
  id: string;
  label: string | null;
  prefix: string | null;
  createdAt: string;
  expiresAt: string | null;
  views: number;
  lastViewedAt: string | null;
}

export function ShareDialog({ surveyId, dashboard, onClose }: { surveyId: string; dashboard: Dashboard; onClose: () => void }) {
  const [rows, setRows] = useState<ShareRow[]>([]);
  const [label, setLabel] = useState("");
  const [expires, setExpires] = useState("");
  const [made, setMade] = useState("");
  const [error, setError] = useState("");
  const load = () => tool<ShareRow[]>("list_dashboard_shares", { surveyId, dashboardId: dashboard.id }).then(setRows, (e) => setError(errorText(e)));
  useEffect(() => void load(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async () => {
    setError("");
    try {
      const r = await tool<{ url: string }>("share_dashboard", { surveyId, dashboardId: dashboard.id, ...(label ? { label } : {}), ...(expires ? { expiresAt: new Date(`${expires}T23:59:59`).toISOString() } : {}) });
      setMade(r.url.startsWith("/") ? `${location.origin}${r.url}` : r.url);
      setLabel("");
      setExpires("");
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal card" role="dialog" aria-modal="true" aria-label="Share dashboard" style={{ maxWidth: 640 }}>
        <div className="row">
          <h3>Share “{dashboard.name}”</h3>
          <span className="spacer" />
          <button type="button" className="ghost" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="small muted">A read-only link shows this dashboard with its layout and the latest numbers, and its PDF, to anyone who has it, without signing in. Text tables show the answers in them.</p>
        <div className="row wrap">
          <input aria-label="Link label" placeholder="Label, e.g. Board pack" value={label} onChange={(e) => setLabel(e.target.value)} />
          <label className="row small">
            Expires
            <input type="date" aria-label="Expires" value={expires} onChange={(e) => setExpires(e.target.value)} />
          </label>
          <button type="button" className="primary small" onClick={create}>
            Create link
          </button>
        </div>
        {made && (
          <div className="success share-new" role="status">
            <div className="small">Copy the link now; it is not shown again.</div>
            <div className="row">
              <code aria-label="New link">{made}</code>
              <button type="button" className="small" onClick={() => void navigator.clipboard?.writeText(made)}>
                Copy
              </button>
            </div>
          </div>
        )}
        {error && <p className="error">{error}</p>}
        <div className="share-list" aria-label="Links">
          {rows.length === 0 && <p className="small muted">No links yet.</p>}
          {rows.map((r) => (
            <div key={r.id} className="share-row">
              <b>{r.label || "Link"}</b>
              <code className="small">{r.prefix}…</code>
              <span className="small muted">
                made {r.createdAt.slice(0, 10)} · {r.views} view{r.views === 1 ? "" : "s"}
                {r.expiresAt ? ` · expires ${r.expiresAt.slice(0, 10)}` : ""}
              </span>
              <span className="spacer" />
              <button
                type="button"
                className="small danger"
                aria-label={`Revoke ${r.label || r.prefix}`}
                onClick={async () => {
                  await tool("revoke_dashboard_share", { surveyId, shareId: r.id }).catch((e) => setError(errorText(e)));
                  await load();
                }}
              >
                Revoke
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
