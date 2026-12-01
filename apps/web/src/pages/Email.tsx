/**
 * Email: campaigns (invitations with reminders and the queue), contacts and
 * lists, the user's own sending accounts, and unsubscribes. Every action is
 * an MCP tool call, so an agent can do the same things.
 */
import { NavLink, Navigate, Route, Routes } from "react-router";
import { Accounts } from "../components/email/Accounts";
import { CampaignDetail } from "../components/email/CampaignDetail";
import { Campaigns } from "../components/email/Campaigns";
import { Contacts } from "../components/email/Contacts";
import { Suppressions } from "../components/email/Suppressions";

export function Email() {
  return (
    <div>
      <div className="page-head">
        <h1>Email</h1>
        <span className="muted">Invitations go out through your own mail server, with rate limits, retries and one-click unsubscribe.</span>
      </div>
      <nav className="tabs">
        {[
          ["campaigns", "Campaigns"],
          ["contacts", "Contacts"],
          ["accounts", "Mail accounts"],
          ["unsubscribes", "Unsubscribes"],
        ].map(([to, label]) => (
          <NavLink key={to} to={`/email/${to}`} className={({ isActive }) => (isActive ? "tab on" : "tab")}>
            {label}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route index element={<Navigate to="campaigns" replace />} />
        <Route path="campaigns" element={<Campaigns />} />
        <Route path="campaigns/:cid" element={<CampaignDetail />} />
        <Route path="contacts" element={<Contacts />} />
        <Route path="accounts" element={<Accounts />} />
        <Route path="unsubscribes" element={<Suppressions />} />
      </Routes>
    </div>
  );
}
