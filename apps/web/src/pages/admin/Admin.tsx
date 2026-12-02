/**
 * The admin dashboard (admin role): an overview, every instance setting,
 * the database (engine, migrations, connection test, backup, restore, copy
 * to another engine), email (accounts, queue, limits, bounces), users and
 * roles, API keys and MCP tokens, the audit log and system health.
 */
import { Link, NavLink, Navigate, Route, Routes } from "react-router";
import { Activity, Check, Database as DatabaseIcon, Download, HardDrive, KeyRound, Languages, LayoutDashboard, Mail, Minus, Palette, ScrollText, Shield, ShieldCheck, SlidersHorizontal, Users as UsersIcon, type LucideIcon } from "lucide-react";
import { ADMIN_SECTIONS } from "../../components/Shell";
import { Users } from "../Users";
import { Audit } from "./Audit";
import { Database } from "./Database";
import { EmailAdmin } from "./EmailAdmin";
import { Health } from "./Health";
import { Overview } from "./Overview";
import { SettingsForm } from "./SettingsForm";
import { Tokens } from "./Tokens";

const SECTIONS = ADMIN_SECTIONS;

const ICONS: Record<string, LucideIcon> = {
  overview: LayoutDashboard,
  general: SlidersHorizontal,
  database: DatabaseIcon,
  email: Mail,
  users: UsersIcon,
  tokens: KeyRound,
  security: Shield,
  storage: HardDrive,
  exports: Download,
  themes: Palette,
  localisation: Languages,
  audit: ScrollText,
  privacy: ShieldCheck,
  health: Activity,
};

const INTRO: Record<string, string> = {
  general: "Name, address and look of this Wexmira instance.",
  security: "Password rules, how long sign-ins last and when sign-in is locked after failures.",
  storage: "Where respondents' uploaded files go and which ones are accepted.",
  exports: "Where MCP exports are written and the defaults of the Export tab.",
  themes: "The look new surveys start with. Each survey can change it on its Theme tab.",
  localisation: "Languages offered for translations and how dates are shown.",
};

export function Admin() {
  return (
    <div className="admin">
      <aside className="admin-nav">
        <h2>Admin</h2>
        <nav aria-label="Admin sections">
          {SECTIONS.map(([to, label]) => {
            const Icon = ICONS[to] ?? SlidersHorizontal;
            return (
              <NavLink key={to} to={`/admin/${to}`}>
                <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
                {label}
              </NavLink>
            );
          })}
        </nav>
      </aside>
      <section className="admin-main">
        <Routes>
          <Route index element={<Navigate to="overview" replace />} />
          <Route path="overview" element={<Overview />} />
          <Route path="database" element={<Database />} />
          <Route path="email" element={<EmailAdmin />} />
          <Route path="users" element={<UsersAndRoles />} />
          <Route path="tokens" element={<Tokens />} />
          <Route path="audit" element={<Audit />} />
          <Route path="health" element={<Health />} />
          <Route
            path="privacy"
            element={
              <>
                <h1>GDPR &amp; privacy</h1>
                <p className="muted">Requests from people, consent records, retention and backups, the breach register, data flows and the record of processing are in the privacy centre, which privacy officers can use too. Wexmira helps with GDPR duties; it can't make an organisation compliant on its own (docs/GDPR.md).</p>
                <p>
                  <Link className="button primary" to="/privacy">
                    Open the privacy centre
                  </Link>
                </p>
                <SettingsForm group="privacy" />
              </>
            }
          />
          {(["general", "security", "storage", "exports", "themes", "localisation"] as const).map((g) => (
            <Route
              key={g}
              path={g}
              element={
                <>
                  <h1>{SECTIONS.find(([k]) => k === g)![1]}</h1>
                  <p className="muted">{INTRO[g]}</p>
                  <SettingsForm group={g} />
                </>
              }
            />
          ))}
          <Route path="*" element={<p className="muted">Unknown section.</p>} />
        </Routes>
      </section>
    </div>
  );
}

const MATRIX: [string, boolean, boolean, boolean][] = [
  ["See surveys, responses, results and dashboards", true, true, true],
  ["Design surveys, logic, quotas, translations", false, true, true],
  ["Save drafts, publish, switch or restore versions, unpublish", false, true, true],
  ["Collect: links, personal links, campaigns and reminders", false, true, true],
  ["Delete responses", false, true, true],
  ["See personal data in responses and exports (changeable per user)", false, true, true],
  ["Delete surveys", false, false, true],
  ["Mail accounts, suppressions, contacts erasure", false, false, true],
  ["Users, settings, database, tokens, audit log", false, false, true],
];

function UsersAndRoles() {
  return (
    <>
      <Users />
      <h2>What each role can do</h2>
      <table className="table compact roles-matrix" aria-label="Role permissions">
        <thead>
          <tr>
            <th />
            <th>viewer</th>
            <th>editor</th>
            <th>admin</th>
          </tr>
        </thead>
        <tbody>
          {MATRIX.map(([what, ...can]) => (
            <tr key={what}>
              <td>{what}</td>
              {can.map((c, i) => (
                <td key={i} className={c ? "ok" : "muted"} aria-label={c ? "yes" : "no"}>
                  {c ? <Check size={16} aria-hidden="true" /> : <Minus size={14} aria-hidden="true" />}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">API keys and MCP tokens get one of these roles too (Admin › API keys &amp; MCP).</p>
    </>
  );
}
