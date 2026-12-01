/**
 * A saved dashboard on the Dashboard tab: its widgets and containers in its
 * own layout (desktop, tablet or phone by the window's width), filters by
 * clicking chart parts, a PDF with the layout, read-only links, and the
 * layout editor for editors. Numbers come from dashboard_data (one call for
 * the whole layout); the layout is stored with set_dashboard_layout.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { breakpointFor, dashboardLayout, walkLayout, type Breakpoint, type Condition, type Dashboard, type DashboardLayout, type Survey } from "@wexmira/schema";
import { ApiError, errorText, tool } from "../../../api";
import { conditionText } from "../../../util";
import { LayoutCanvas } from "./LayoutCanvas";
import { LayoutConflict, LayoutEditor } from "./LayoutEditor";
import { ShareDialog } from "./ShareDialog";
import { filterFor, type DashboardData, type QA } from "./widgets";

type Status = "partial" | "complete" | "screenout" | "quota_full";

export interface SavedDashboardProps {
  surveyId: string;
  survey: Survey;
  revision: number;
  dashboards: Dashboard[];
  current: Dashboard;
  canEdit: boolean;
  onOpen: (d: Dashboard | null) => void;
  reload: () => Promise<void>;
}

const same = (a: Condition, b: Condition) => JSON.stringify(a) === JSON.stringify(b);

/** What a layout's numbers depend on (moving and resizing don't need new numbers). */
export function dataKey(l: DashboardLayout): string {
  const parts: string[] = [];
  walkLayout(l.items, (i) => i.kind === "widget" && parts.push([i.id, i.type, i.question, i.row, i.column, i.segment, i.metric, i.option, i.limit].join("|")));
  return parts.join(";");
}

/** The breakpoint for the width of an element, kept up to date. */
export function useBreakpoint(): [React.RefObject<HTMLDivElement | null>, Breakpoint] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [bp, setBp] = useState<Breakpoint>("desktop");
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBp(breakpointFor(el.getBoundingClientRect().width)));
    ro.observe(el);
    setBp(breakpointFor(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);
  return [ref, bp];
}

export function SavedDashboard(p: SavedDashboardProps) {
  const d = p.current;
  const saved = useMemo(() => dashboardLayout(p.survey, d), [p.survey, d]);
  const [filters, setFilters] = useState<Condition[]>(d.filters ?? []);
  const [status, setStatus] = useState<Status[]>((d.status as Status[]) ?? ["complete"]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<DashboardLayout | null>(null);
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");
  const [sharing, setSharing] = useState(false);
  /** The survey revision the editor was opened on: Save sends it so an agent's change in between is not overwritten. */
  const [baseRevision, setBaseRevision] = useState(p.revision);
  const [ref, bp] = useBreakpoint();

  useEffect(() => {
    setFilters(d.filters ?? []);
    setStatus((d.status as Status[]) ?? ["complete"]);
    setEditing(false);
  }, [d.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const layoutForData = editing && draft ? draft : saved;
  const key = dataKey(layoutForData);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      tool<{ data: DashboardData }>("dashboard_data", { surveyId: p.surveyId, dashboardId: d.id, ...(editing && draft ? { layout: draft } : {}), filters, status })
        .then((r) => live && (setData(r.data), setError("")))
        .catch((e) => live && setError(errorText(e)));
    }, editing ? 300 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key, p.revision, JSON.stringify(filters), status.join(), d.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (f: Condition) => setFilters((list) => (list.some((x) => same(x, f)) ? list.filter((x) => !same(x, f)) : [...list, f]));
  const pick = (q: QA, id: string, row?: string) => toggle(filterFor(q, id, row));
  const isOn = (q: QA, id: string) => filters.some((f) => same(f, filterFor(q, id)));
  const pdfHref = `/api/surveys/${encodeURIComponent(p.surveyId)}/dashboards/${encodeURIComponent(d.id)}/pdf?status=${status.join(",")}${filters.length ? `&filters=${encodeURIComponent(JSON.stringify(filters))}` : ""}`;
  const fixed = saved.width === "fixed" ? { maxWidth: saved.maxWidth ?? 1200, margin: "0 auto" } : undefined;

  return (
    <div className="dashboard">
      <div className="dash-bar card no-print">
        <label className="row small">
          View
          <select aria-label="Saved dashboard" value={d.id} disabled={editing} onChange={(e) => p.onOpen(p.dashboards.find((x) => x.id === e.target.value) ?? null)}>
            <option value="">All questions</option>
            {p.dashboards.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        {p.canEdit && !editing && (
          <button type="button" className="small primary" onClick={() => (setDraft(saved), setBaseRevision(p.revision), setEditing(true))}>
            Edit layout
          </button>
        )}
        {p.canEdit && !editing && (
          <button type="button" className="small" onClick={() => setSharing(true)}>
            Share
          </button>
        )}
        {!editing && (
          <a className="button small" href={pdfHref}>
            PDF
          </a>
        )}
        {p.canEdit && !editing && (
          <button
            type="button"
            className="ghost small danger"
            onClick={async () => {
              if (!confirm("Delete this dashboard?")) return;
              await tool("delete_dashboard", { surveyId: p.surveyId, dashboardId: d.id }).catch((e) => setError(errorText(e)));
              p.onOpen(null);
              await p.reload();
            }}
          >
            Delete
          </button>
        )}
        <span className="spacer" />
        <span className="row small" role="group" aria-label="Statuses">
          {(["complete", "partial", "screenout", "quota_full"] as Status[]).map((st) => (
            <label key={st} className="check">
              <input type="checkbox" checked={status.includes(st)} onChange={(e) => setStatus(e.target.checked ? [...status, st] : status.filter((x) => x !== st).length ? status.filter((x) => x !== st) : status)} />
              {st.replace("_", " ")}
            </label>
          ))}
        </span>
      </div>

      <div className="filters no-print" aria-label="Filters">
        <b className="small">Base: {data ? `${data.base} of ${data.total}` : "…"} responses</b>
        {filters.map((f, i) => (
          <span key={i} className="chip on">
            {conditionText(f)}
            <button type="button" className="ghost tiny" aria-label={`Remove filter ${conditionText(f)}`} onClick={() => toggle(f)}>
              ×
            </button>
          </span>
        ))}
        {filters.length > 0 ? (
          <button type="button" className="ghost small" onClick={() => setFilters([])}>
            Clear filters
          </button>
        ) : (
          !editing && <span className="small muted">Click a bar, slice or word to filter every widget.</span>
        )}
      </div>
      {error && <p className="error">{error}</p>}

      {editing && draft ? (
        <LayoutEditor
          surveyId={p.surveyId}
          survey={p.survey}
          initial={saved}
          data={data}
          onDraft={setDraft}
          onCancel={() => (setEditing(false), setDraft(null))}
          onSave={async (l, force) => {
            try {
              await tool("set_dashboard_layout", { surveyId: p.surveyId, dashboardId: d.id, layout: l, ...(force ? {} : { expectedRevision: baseRevision }) });
            } catch (e) {
              if (e instanceof ApiError && e.status === 409) throw new LayoutConflict();
              throw e;
            }
            await p.reload();
            setEditing(false);
            setDraft(null);
          }}
          onReloadLatest={async () => {
            setEditing(false);
            setDraft(null);
            await p.reload();
          }}
        />
      ) : (
        <div ref={ref} style={fixed}>
          <LayoutCanvas layout={saved} bp={bp} data={data} onPick={pick} isOn={isOn} />
        </div>
      )}
      {sharing && <ShareDialog surveyId={p.surveyId} dashboard={d} onClose={() => setSharing(false)} />}
    </div>
  );
}
