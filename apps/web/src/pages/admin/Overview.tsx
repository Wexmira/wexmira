/** Admin home: key numbers, completes per day, top surveys, recent activity and a health line. */
import { Link } from "react-router";
import { api } from "../../api";
import { Messages, QueueCounts, useLoad } from "../../components/email/shared";
import { fmtDate } from "../../util";

interface OverviewData {
  surveys: { total: number; draft: number; open: number; closed: number; archived: number };
  versions: number;
  responses: { total: number; complete: number; partial: number; screenout: number; quota_full: number; last7Days: number; last30Days: number; perDay: { day: string; n: number }[] };
  emails: Record<string, number>;
  contacts: number;
  suppressions: number;
  users: number;
  mailAccounts: number;
  tokens: number;
  topSurveys: { id: string; title: string; status: string; completes: number }[];
}
interface AuditPage {
  entries: { id: number; at: string; actor: string; action: string; target: string | null }[];
}
interface HealthData {
  app: { version: string };
  uptimeSeconds: number;
  database: { engine: string; version: string; migrations: { pending: number[] } };
  queue: { waiting: number; failed: number; paused: boolean };
}

export function Overview() {
  const o = useLoad(() => api<OverviewData>("GET", "/api/admin/overview"), [], null);
  const log = useLoad(() => api<AuditPage>("GET", "/api/admin/audit?limit=8"), [], null);
  const h = useLoad(() => api<HealthData>("GET", "/api/admin/health"), [], null);
  const d = o.data;
  return (
    <div>
      <h1>Overview</h1>
      <Messages error={o.error || log.error || h.error} />
      {d && (
        <>
          <div className="kpis" aria-label="Key numbers">
            <Kpi label="Surveys" value={d.surveys.total} sub={`${d.surveys.open} open · ${d.surveys.draft} draft · ${d.surveys.closed} closed`} to="/surveys" />
            <Kpi label="Completed responses" value={d.responses.complete} sub={`${d.responses.last7Days} in 7 days · ${d.responses.last30Days} in 30 days`} />
            <Kpi label="Partial responses" value={d.responses.partial} sub={`${d.responses.screenout} screened out · ${d.responses.quota_full} quota full`} />
            <Kpi label="Published versions" value={d.versions} sub="across all surveys" />
            <Kpi label="Emails sent" value={d.emails.sent ?? 0} sub={`${(d.emails.queued ?? 0) + (d.emails.sending ?? 0)} waiting · ${d.emails.failed ?? 0} failed`} to="/admin/email" />
            <Kpi label="Contacts" value={d.contacts} sub={`${d.suppressions} unsubscribed or bounced`} to="/email/contacts" />
            <Kpi label="Users" value={d.users} sub={`${d.tokens} active API keys / MCP tokens`} to="/admin/users" />
            <Kpi label="Mail accounts" value={d.mailAccounts} sub="your own SMTP / Gmail" to="/admin/email" />
          </div>
          <div className="grid-2">
            <section className="card" aria-label="Completes per day">
              <h2>Completes, last 14 days</h2>
              <Bars data={d.responses.perDay} />
            </section>
            <section className="card" aria-label="Top surveys">
              <h2>Most answered surveys</h2>
              {d.topSurveys.length ? (
                <table className="table compact">
                  <tbody>
                    {d.topSurveys.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <Link to={`/surveys/${encodeURIComponent(s.id)}/results`}>{s.title}</Link>
                        </td>
                        <td>
                          <span className={`pill pill-${s.status}`}>{s.status}</span>
                        </td>
                        <td className="num">{s.completes}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="muted">No completed responses yet.</p>
              )}
            </section>
            <section className="card" aria-label="Recent activity">
              <div className="card-head">
                <h2>Recent activity</h2>
                <span className="spacer" />
                <Link to="/admin/audit" className="small">
                  Audit log →
                </Link>
              </div>
              <ul className="history">
                {log.data?.entries.map((e) => (
                  <li key={e.id}>
                    <span className="muted small">{fmtDate(e.at)}</span> <b>{e.actor}</b> {e.action.replace(/_/g, " ")} {e.target && <span className="mono small">{e.target}</span>}
                  </li>
                ))}
              </ul>
            </section>
            <section className="card" aria-label="System">
              <div className="card-head">
                <h2>System</h2>
                <span className="spacer" />
                <Link to="/admin/health" className="small">
                  Health →
                </Link>
              </div>
              {h.data && (
                <ul className="plain">
                  <li>
                    Wexmira {h.data.app.version}, up {uptime(h.data.uptimeSeconds)}
                  </li>
                  <li>
                    Database: {h.data.database.engine} {h.data.database.version.split(" ").slice(0, 2).join(" ")} {h.data.database.migrations.pending.length ? <span className="bad">({h.data.database.migrations.pending.length} migrations pending)</span> : <span className="ok">✓ up to date</span>}
                  </li>
                  <li>
                    Email queue: {h.data.queue.waiting} waiting, {h.data.queue.failed} failed {h.data.queue.paused && <span className="pill pill-closed">sending paused</span>}
                  </li>
                  <li>
                    <QueueCounts stats={d.emails} />
                  </li>
                </ul>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}

export const uptime = (s: number) => (s < 120 ? `${s} s` : s < 7200 ? `${Math.round(s / 60)} min` : s < 172800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`);

function Kpi({ label, value, sub, to }: { label: string; value: number; sub: string; to?: string }) {
  const body = (
    <>
      <span className="kpi-value">{value.toLocaleString()}</span>
      <span className="kpi-label">{label}</span>
      <span className="muted small">{sub}</span>
    </>
  );
  return to ? (
    <Link className="kpi card" to={to}>
      {body}
    </Link>
  ) : (
    <div className="kpi card">{body}</div>
  );
}

function Bars({ data }: { data: { day: string; n: number }[] }) {
  const max = Math.max(1, ...data.map((d) => d.n));
  const w = 28;
  return (
    <svg viewBox={`0 0 ${data.length * w} 130`} className="bars" role="img" aria-label={`Completes per day: ${data.map((d) => `${d.day} ${d.n}`).join(", ")}`}>
      {data.map((d, i) => {
        const h = (d.n / max) * 90;
        return (
          <g key={d.day}>
            <rect x={i * w + 4} y={100 - h} width={w - 8} height={Math.max(h, d.n ? 2 : 0)} rx={3} className="ov-bar" />
            {d.n > 0 && (
              <text x={i * w + w / 2} y={96 - h} textAnchor="middle" className="ov-bar-n">
                {d.n}
              </text>
            )}
            {i % 2 === 0 && (
              <text x={i * w + w / 2} y={118} textAnchor="middle" className="ov-bar-day">
                {d.day.slice(5)}
              </text>
            )}
          </g>
        );
      })}
      <line x1={0} x2={data.length * w} y1={100} y2={100} className="axis" />
    </svg>
  );
}
