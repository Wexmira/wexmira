/**
 * The privacy centre (/privacy) for admins and privacy officers: a GDPR checklist of what is configured and
 * what is missing, security alerts, privacy requests from people (find, copy, correct, restrict, object,
 * withdraw, erase), consent records, retention and backups, the breach register, data flows, the record of
 * processing and DPIA drafts, and the privacy settings. Everything runs through the MCP privacy tools.
 */
import { NavLink, Navigate, Route, Routes } from "react-router";
import { AlertTriangle, CheckCircle2, CircleDashed, ClipboardCheck, Database, FileText, Inbox, ListChecks, Settings2, ShieldAlert, Signature, Workflow, type LucideIcon } from "lucide-react";
import { tool } from "../../api";
import { useAuth } from "../../auth";
import { Messages, useLoad } from "../../components/email/shared";
import { PRIVACY_SECTIONS } from "../../components/Shell";
import { SettingsForm } from "../admin/SettingsForm";
import { Breaches } from "./Breaches";
import { ConsentRecords } from "./ConsentRecords";
import { Flows } from "./Flows";
import { Records } from "./Records";
import { Requests } from "./Requests";
import { Retention } from "./Retention";

const ICONS: Record<string, LucideIcon> = { checklist: ListChecks, requests: Inbox, consent: Signature, retention: Database, breaches: ShieldAlert, flows: Workflow, records: FileText, settings: Settings2 };

export function PrivacyCenter() {
  return (
    <div className="admin privacy-center">
      <aside className="admin-nav">
        <h2>Privacy</h2>
        <nav aria-label="Privacy sections">
          {PRIVACY_SECTIONS.map(([to, label]) => {
            const Icon = ICONS[to] ?? ClipboardCheck;
            return (
              <NavLink key={to} to={`/privacy/${to}`}>
                <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
                {label}
              </NavLink>
            );
          })}
        </nav>
      </aside>
      <section className="admin-main">
        <Routes>
          <Route index element={<Navigate to="checklist" replace />} />
          <Route path="checklist" element={<Checklist />} />
          <Route path="requests/*" element={<Requests />} />
          <Route path="consent" element={<ConsentRecords />} />
          <Route path="retention" element={<Retention />} />
          <Route path="breaches" element={<Breaches />} />
          <Route path="flows" element={<Flows />} />
          <Route path="records" element={<Records />} />
          <Route
            path="settings"
            element={
              <>
                <h1>Privacy settings</h1>
                <p className="muted">The organisation's details used in notices and records, how strict the publish check is, what AI agents see, retention defaults and backups. Some settings are admin only.</p>
                <SettingsForm group="privacy" />
              </>
            }
          />
          <Route path="*" element={<p className="muted">Unknown section.</p>} />
        </Routes>
      </section>
    </div>
  );
}

interface ChecklistData {
  items: { id: string; area: string; label: string; status: "ok" | "missing" | "warn"; detail: string }[];
  ok: number;
  total: number;
}
interface Alert {
  level: "info" | "warning" | "critical";
  kind: string;
  message: string;
  at?: string;
}
interface Stats {
  total: number;
  open: number;
  overdue: number;
  dueWithin7Days: number;
}

function Checklist() {
  const { user } = useAuth();
  const list = useLoad(() => tool<ChecklistData>("compliance_checklist"), [], null);
  const alerts = useLoad(() => tool<Alert[]>("security_alerts"), [], []);
  const stats = useLoad(() => tool<Stats>("subject_request_stats"), [], null);
  const d = list.data;
  const areas = d ? [...new Set(d.items.map((i) => i.area))] : [];
  const pct = d ? Math.round((d.ok / d.total) * 100) : 0;
  return (
    <div>
      <h1>GDPR checklist</h1>
      <p className="muted">
        What this instance has configured and what is missing. Wexmira gives you tools and safe defaults; it can't make your organisation compliant on its own (lawful basis, notices, contracts, staff and timely answers stay with you). Not legal advice.
      </p>
      <Messages error={list.error || alerts.error || stats.error} />
      {d && (
        <div className="kpis" aria-label="Privacy numbers">
          <div className="kpi">
            <span className="kpi-label">Checklist</span>
            <strong className="kpi-value">
              {d.ok} / {d.total}
            </strong>
            <span className="meter" aria-hidden="true">
              <span style={{ width: `${pct}%` }} />
            </span>
          </div>
          <div className="kpi">
            <span className="kpi-label">Open requests</span>
            <strong className="kpi-value">{stats.data?.open ?? 0}</strong>
            <span className="small muted">{stats.data?.dueWithin7Days ?? 0} due within 7 days</span>
          </div>
          <div className="kpi">
            <span className="kpi-label">Overdue requests</span>
            <strong className={`kpi-value${stats.data?.overdue ? " danger" : ""}`}>{stats.data?.overdue ?? 0}</strong>
          </div>
          <div className="kpi">
            <span className="kpi-label">Alerts</span>
            <strong className={`kpi-value${alerts.data.some((a) => a.level === "critical") ? " danger" : ""}`}>{alerts.data.length}</strong>
          </div>
        </div>
      )}
      {alerts.data.length > 0 && (
        <section className="card" aria-label="Security alerts">
          <h2>Alerts</h2>
          <ul className="issues">
            {alerts.data.map((a, i) => (
              <li key={i} className={`issue issue-${a.level === "critical" ? "error" : a.level === "warning" ? "warn" : "info"}`}>
                <AlertTriangle size={15} aria-hidden="true" /> <span>{a.message}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {areas.map((area) => (
        <section className="card checklist" key={area} aria-label={area}>
          <h2>{area}</h2>
          <ul>
            {d!.items
              .filter((i) => i.area === area)
              .map((i) => (
                <li key={i.id} className={`check-${i.status}`} data-check={i.id}>
                  {i.status === "ok" ? <CheckCircle2 size={17} aria-label="done" /> : i.status === "warn" ? <AlertTriangle size={17} aria-label="check" /> : <CircleDashed size={17} aria-label="missing" />}
                  <span>
                    <strong>{i.label}</strong>
                    <span className="muted small"> {i.detail}</span>
                  </span>
                </li>
              ))}
          </ul>
        </section>
      ))}
      <p className="muted small">Signed in as {user?.email}. Guides and templates: docs/GDPR.md and docs/compliance/ in the Wexmira repository.</p>
    </div>
  );
}
