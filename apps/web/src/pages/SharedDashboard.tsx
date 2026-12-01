/**
 * Read-only dashboards outside the signed-in app:
 *  - /share/d/:token: a read-only link (share_dashboard); the numbers come
 *    from /api/share/dashboards/:token, with a PDF download.
 *  - /__dashboard: the page the dashboard renderer (preview_dashboard_screenshot,
 *    export_dashboard_pdf) loads in headless Chrome, with everything handed
 *    over in window.__WX_DASHBOARD__; it marks <body data-preview-ready> when
 *    pictures have loaded.
 */
import { useEffect, useState } from "react";
import { useParams } from "react-router";
import type { Condition, DashboardLayout } from "@wexmira/schema";
import { LayoutCanvas } from "../components/dashboard/layout/LayoutCanvas";
import { useBreakpoint } from "../components/dashboard/layout/SavedDashboard";
import type { DashboardData } from "../components/dashboard/layout/widgets";
import { conditionText } from "../util";

export interface DashboardPayload {
  surveyId: string;
  surveyTitle: string;
  version: number;
  dashboard: { id: string; name: string };
  layout: DashboardLayout;
  data: DashboardData;
  filters: Condition[];
  status: string[];
  generatedAt: string;
}

export function ReadOnlyDashboard({ p, pdf }: { p: DashboardPayload; pdf?: string }) {
  const [ref, bp] = useBreakpoint();
  const fixed = p.layout.width === "fixed" ? { maxWidth: p.layout.maxWidth ?? 1200, margin: "0 auto" } : undefined;
  return (
    <div className="shared-page" style={fixed}>
      <header className="dash-head-shared">
        <h1>{p.dashboard.name}</h1>
        <span className="muted">{p.surveyTitle}</span>
        <span className="spacer" />
        <span className="small muted">
          Base {p.data.base} of {p.data.total} responses ({p.status.join(", ").replace(/_/g, " ")}) · {new Date(p.generatedAt).toLocaleString()}
        </span>
        {pdf && (
          <a className="button small no-print" href={pdf}>
            Download PDF
          </a>
        )}
      </header>
      {p.filters.length > 0 && (
        <p className="small" aria-label="Filters">
          Filters: {p.filters.map((f) => conditionText(f)).join(" · ")}
        </p>
      )}
      <div ref={ref}>
        <LayoutCanvas layout={p.layout} bp={bp} data={p.data} />
      </div>
    </div>
  );
}

export function SharedDashboard() {
  const { token = "" } = useParams();
  const [p, setP] = useState<DashboardPayload | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    fetch(`/api/share/dashboards/${encodeURIComponent(token)}`)
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error ?? `Error ${r.status}`);
        setP(body as DashboardPayload);
        document.title = `${(body as DashboardPayload).dashboard.name} · ${(body as DashboardPayload).surveyTitle}`;
      })
      .catch((e: Error) => setError(e.message));
  }, [token]);
  if (error)
    return (
      <div className="center">
        <h1>Dashboard not available</h1>
        <p className="muted">{error}</p>
      </div>
    );
  if (!p) return <div className="center muted">Loading…</div>;
  return <ReadOnlyDashboard p={p} pdf={`/api/share/dashboards/${encodeURIComponent(token)}/pdf`} />;
}

export function DashboardFrame() {
  const p = (window as unknown as { __WX_DASHBOARD__?: DashboardPayload }).__WX_DASHBOARD__;
  useEffect(() => {
    if (!p?.layout) {
      document.body.dataset.previewError = "No dashboard was handed to the page.";
      document.body.dataset.previewReady = "1";
      return;
    }
    document.title = `${p.dashboard.name} · ${p.surveyTitle}`;
    // Ready once the grid has its width (breakpoint) and every picture has loaded or failed.
    const timer = setTimeout(() => (document.body.dataset.previewReady = "1"), 8000);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const pending = [...document.images].filter((i) => !i.complete).map((i) => new Promise((ok) => ((i.onload = ok), (i.onerror = ok))));
        void Promise.all(pending).then(() => {
          clearTimeout(timer);
          requestAnimationFrame(() => (document.body.dataset.previewReady = "1"));
        });
      }),
    );
    return () => clearTimeout(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!p?.layout) return <p>No dashboard to show.</p>;
  return <ReadOnlyDashboard p={p} />;
}
