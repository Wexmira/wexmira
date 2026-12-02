import { useEffect, useState, type FormEvent } from "react";
import { api, errorText, type Role, type User } from "../api";
import { useAuth } from "../auth";
import { fmtDate } from "../util";

const ROLES: { role: Role; text: string }[] = [
  { role: "admin", text: "everything, incl. users, mail accounts, deleting surveys" },
  { role: "editor", text: "design, publish, collect and send" },
  { role: "viewer", text: "read surveys, responses and results" },
];

export function Users() {
  const { user: me, setUser } = useAuth();
  const [users, setUsers] = useState<User[]>([]);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ email: "", name: "", role: "editor" as Role, password: "" });

  const load = async () => setUsers(await api<User[]>("GET", "/api/users"));
  useEffect(() => {
    load().catch((e) => setError(errorText(e)));
  }, []);

  /** Run an action, then reload the list (unless the action returns false). */
  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      if ((await fn()) !== false) await load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  /** PATCH a user. A change to your own account (e.g. demoting yourself) updates the top bar and routes at once. */
  const patch = (u: User, body: Record<string, unknown>) =>
    act(async () => {
      const updated = await api<User>("PATCH", `/api/users/${u.id}`, body);
      if (updated.id !== me?.id) return;
      setUser(updated);
      return updated.role === "admin"; // not admin any more: this page is gone, the route sends you to Surveys
    });

  const add = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      await api("POST", "/api/users", form);
      setForm({ email: "", name: "", role: "editor", password: "" });
    });
  };

  return (
    <div>
      <div className="page-head">
        <h1>Users</h1>
        <span className="muted">{users.length} people</span>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <table className="table scroll-sm" aria-label="Users">
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Role</th>
            <th>Personal data</th>
            <th>Status</th>
            <th>Last sign-in</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id} className={u.disabled ? "dim" : ""}>
              <td>{u.name || <span className="muted">–</span>}</td>
              <td>{u.email}</td>
              <td>
                <select aria-label={`Role of ${u.email}`} value={u.role} onChange={(e) => patch(u, { role: e.target.value })}>
                  {ROLES.map((r) => (
                    <option key={r.role} value={r.role}>
                      {r.role}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                <select aria-label="Personal data access" title={`Personal data ${u.email} sees`} value={u.personalData ?? ""} onChange={(e) => patch(u, { personalData: e.target.value || null })}>
                  <option value="">by role ({u.role === "viewer" ? "redacted" : "full"})</option>
                  <option value="full">full</option>
                  <option value="pseudonymised">pseudonymised</option>
                  <option value="redacted">redacted</option>
                </select>
                <label className="small check" title="Handles privacy requests, retention, breaches and records">
                  <input type="checkbox" checked={!!u.privacyOfficer} onChange={(e) => patch(u, { privacyOfficer: e.target.checked })} aria-label="Privacy officer" /> privacy officer
                </label>
              </td>
              <td>
                {u.disabled ? <span className="pill pill-closed">disabled</span> : <span className="pill pill-open">active</span>} {u.totpEnabled && <span className="pill" title="Two-factor sign-in">2FA</span>}
              </td>
              <td>{fmtDate(u.lastLoginAt)}</td>
              <td className="actions">
                <button
                  className="ghost"
                  onClick={() => {
                    const pw = prompt(`New password for ${u.email} (8+ characters)`);
                    if (pw) void patch(u, { password: pw });
                  }}
                >
                  Reset password
                </button>
                {u.id !== me?.id && (
                  <>
                    {u.totpEnabled && (
                      <button className="ghost" onClick={() => confirm(`Turn off two-factor sign-in for ${u.email}? They set it up again at the next sign-in if it is required.`) && patch(u, { reset2fa: true })}>
                        Reset 2FA
                      </button>
                    )}
                    <button className="ghost" onClick={() => patch(u, { disabled: !u.disabled })}>
                      {u.disabled ? "Enable" : "Disable"}
                    </button>
                    <button className="ghost danger" onClick={() => confirm(`Delete ${u.email}?`) && act(() => api("DELETE", `/api/users/${u.id}`))}>
                      Delete
                    </button>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <form className="card inline-form" onSubmit={add} aria-label="Add user">
        <h2>Add a user</h2>
        <input placeholder="Email" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} aria-label="New user email" />
        <input placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label="New user name" />
        <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })} aria-label="New user role">
          {ROLES.map((r) => (
            <option key={r.role} value={r.role}>
              {r.role}
            </option>
          ))}
        </select>
        <input placeholder="Password (8+)" type="password" autoComplete="new-password" required minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} aria-label="New user password" />
        <button className="primary">Add user</button>
      </form>
      <ul className="muted roles-help">
        {ROLES.map((r) => (
          <li key={r.role}>
            <span className={`role role-${r.role}`}>{r.role}</span> {r.text}
          </li>
        ))}
      </ul>
    </div>
  );
}
