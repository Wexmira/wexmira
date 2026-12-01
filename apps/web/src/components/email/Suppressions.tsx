/** Addresses that are never emailed: unsubscribed, bounced, complained or added by hand. */
import { useState, type FormEvent } from "react";
import { tool } from "../../api";
import { useCan } from "../../auth";
import { fmtDate } from "../../util";
import { Messages, useAction, useLoad } from "./shared";

interface Suppression {
  email: string;
  reason: "unsubscribe" | "bounce" | "complaint" | "manual";
  detail: string | null;
  createdAt: string;
}

export function Suppressions() {
  const isAdmin = useCan("admin");
  const list = useLoad(() => tool<Suppression[]>("list_suppressions"), [], []);
  const { run, error, notice, busy } = useAction(list.reload);
  const [email, setEmail] = useState("");
  const [search, setSearch] = useState("");

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => tool("suppress_email", { email, reason: "manual" }), `${email} will not be emailed again.`)) setEmail("");
  };
  const shown = list.data.filter((s) => s.email.toLowerCase().includes(search.toLowerCase()));

  return (
    <div>
      <Messages error={error || list.error} notice={notice} />
      <div className="filters">
        <span className="muted small">
          {list.data.length} addresses. People who unsubscribe or complain can only opt in again themselves; manual and bounce entries can be removed.
        </span>
        <input className="search" type="search" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search unsubscribes" />
      </div>
      <table className="table scroll-sm" aria-label="Unsubscribes">
        <thead>
          <tr>
            <th>Email</th>
            <th>Reason</th>
            <th className="hide-sm">Detail</th>
            <th>Since</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {shown.map((s) => (
            <tr key={s.email}>
              <td>{s.email}</td>
              <td>
                <span className={`pill pill-sup-${s.reason}`}>{s.reason}</span>
              </td>
              <td className="hide-sm cell" title={s.detail ?? ""}>
                {s.detail ?? ""}
              </td>
              <td>{fmtDate(s.createdAt)}</td>
              <td className="actions">
                {isAdmin && (s.reason === "manual" || s.reason === "bounce") && (
                  <button className="ghost" disabled={busy} onClick={() => confirm(`Allow email to ${s.email} again?`) && run(() => tool("unsuppress_email", { email: s.email }), `${s.email} can be emailed again.`)}>
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
          {!shown.length && (
            <tr>
              <td colSpan={5} className="muted">
                {list.data.length ? "No match." : "Nobody has unsubscribed yet."}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {isAdmin && (
        <form className="card inline-form" onSubmit={add} aria-label="Suppress an address">
          <h2>Stop emailing an address</h2>
          <input type="email" required placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Address to suppress" />
          <button className="primary" disabled={busy}>
            Suppress
          </button>
          <span className="muted small">e.g. when someone asks by phone. Emails waiting in the queue to it are dropped.</span>
        </form>
      )}
    </div>
  );
}
