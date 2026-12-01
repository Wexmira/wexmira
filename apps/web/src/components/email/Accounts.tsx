/** The user's own sending accounts: Gmail, Workspace, Outlook, any SMTP server or a provider's SMTP relay. */
import { useState, type FormEvent } from "react";
import { tool } from "../../api";
import { useCan } from "../../auth";
import { fmtDate } from "../../util";
import { Messages, useAction, useLoad, type MailAccount } from "./shared";

type Presets = Record<string, { label: string; host?: string; port?: number; secure?: boolean; notes: string }>;

const empty = { name: "", provider: "gmail", fromEmail: "", fromName: "", replyTo: "", host: "", port: "", secure: true, user: "", pass: "", ratePerMinute: "20", dailyLimit: "", isDefault: false };
type Form = typeof empty;

export function Accounts() {
  const isAdmin = useCan("admin");
  const accounts = useLoad(() => tool<MailAccount[]>("list_mail_accounts"), [], []);
  const presets = useLoad(() => tool<Presets>("list_mail_providers"), [], {} as Presets);
  const { run, error, notice, busy } = useAction(accounts.reload);
  const [editing, setEditing] = useState<MailAccount | "new" | null>(null);
  const [form, setForm] = useState<Form>(empty);
  const [testTo, setTestTo] = useState("");

  const open = (a: MailAccount | "new") => {
    setEditing(a);
    setForm(a === "new" ? { ...empty, isDefault: accounts.data.length === 0 } : { ...empty, name: a.name, provider: a.provider, fromEmail: a.fromEmail, ratePerMinute: String(a.ratePerMinute), dailyLimit: a.dailyLimit ? String(a.dailyLimit) : "", isDefault: a.isDefault });
  };
  const preset = presets.data[form.provider];
  const custom = form.provider === "smtp";

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const common = {
      name: form.name,
      fromEmail: form.fromEmail,
      ratePerMinute: Number(form.ratePerMinute) || 20,
      ...(form.isDefault ? { isDefault: true } : {}),
    };
    const login = {
      ...(form.host ? { host: form.host } : {}),
      ...(form.port ? { port: Number(form.port) } : {}),
      ...(form.host || form.port ? { secure: form.secure } : {}),
      ...(form.user ? { user: form.user } : {}),
      ...(form.pass ? { pass: form.pass } : {}),
    };
    const ok =
      editing === "new"
        ? await run(
            () =>
              tool("add_mail_account", {
                ...common,
                provider: form.provider,
                user: form.user || form.fromEmail,
                ...login,
                ...(form.fromName ? { fromName: form.fromName } : {}),
                ...(form.replyTo ? { replyTo: form.replyTo } : {}),
                ...(form.dailyLimit ? { dailyLimit: Number(form.dailyLimit) } : {}),
              }),
            "Account added. Test it before sending.",
          )
        : await run(
            () =>
              tool("update_mail_account", {
                accountId: (editing as MailAccount).id,
                ...common,
                ...login,
                ...(form.fromName ? { fromName: form.fromName } : {}),
                ...(form.replyTo ? { replyTo: form.replyTo } : {}),
                dailyLimit: form.dailyLimit ? Number(form.dailyLimit) : null,
              }),
            "Saved.",
          );
    if (ok) setEditing(null);
  };

  const set = (k: keyof Form) => (e: { target: { value: string; checked?: boolean; type?: string } }) => setForm({ ...form, [k]: e.target.type === "checkbox" ? !!e.target.checked : e.target.value });

  return (
    <div>
      <Messages error={error || accounts.error} notice={notice} />
      {accounts.loaded && accounts.data.length === 0 && (
        <p className="notice">No mail account yet. {isAdmin ? "Add your own Gmail, Outlook or SMTP account to send invitations." : "Ask an admin to add one."}</p>
      )}
      {accounts.data.length > 0 && (
        <table className="table scroll-sm" aria-label="Mail accounts">
          <thead>
            <tr>
              <th>Name</th>
              <th>Provider</th>
              <th>Sender</th>
              <th className="hide-sm">Limits</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {accounts.data.map((a) => (
              <tr key={a.id}>
                <td>
                  {a.name} {a.isDefault && <span className="badge">default</span>}
                </td>
                <td>{presets.data[a.provider]?.label ?? a.provider}</td>
                <td>{a.fromEmail}</td>
                <td className="hide-sm small">
                  {a.ratePerMinute}/min{a.dailyLimit ? `, ${a.dailyLimit}/day` : ""}
                </td>
                <td>{a.verifiedAt ? <span className="pill pill-open" title={`Checked ${fmtDate(a.verifiedAt)}`}>verified</span> : <span className="pill pill-draft">not tested</span>}</td>
                <td className="actions">
                  {isAdmin && (
                    <>
                      <button className="ghost" disabled={busy} onClick={() => run(() => tool("test_mail_account", { accountId: a.id, ...(testTo ? { sendTo: testTo } : {}) }), testTo ? `Login works; a test email went to ${testTo}.` : "Login works.")}>
                        Test
                      </button>
                      <button className="ghost" onClick={() => open(a)}>
                        Edit
                      </button>
                      <button className="ghost danger" onClick={() => confirm(`Remove ${a.name} and its stored password?`) && run(() => tool("remove_mail_account", { accountId: a.id, confirm: true }), "Account removed.")}>
                        Remove
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {isAdmin && accounts.data.length > 0 && (
        <label className="small row test-to">
          Send a test email to <input type="email" placeholder="you@example.com (optional)" value={testTo} onChange={(e) => setTestTo(e.target.value)} aria-label="Test email address" /> when testing
        </label>
      )}
      {isAdmin && !editing && (
        <button className="primary" onClick={() => open("new")}>
          Add mail account
        </button>
      )}

      {editing && (
        <form className="card stack" onSubmit={save} aria-label={editing === "new" ? "Add mail account" : "Edit mail account"}>
          <h2>{editing === "new" ? "Add a mail account" : `Edit ${editing.name}`}</h2>
          <div className="grid-2">
            <label>
              Provider
              <select value={form.provider} disabled={editing !== "new"} onChange={(e) => setForm({ ...form, provider: e.target.value, secure: presets.data[e.target.value]?.secure ?? true })} aria-label="Provider">
                {Object.entries(presets.data).map(([id, p]) => (
                  <option key={id} value={id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Name
              <input required value={form.name} onChange={set("name")} placeholder="e.g. CX team Gmail" aria-label="Account name" />
            </label>
          </div>
          {preset && <p className="muted small">{preset.notes}</p>}
          <div className="grid-2">
            <label>
              From address
              <input required type="email" value={form.fromEmail} onChange={set("fromEmail")} aria-label="From address" />
            </label>
            <label>
              From name
              <input value={form.fromName} onChange={set("fromName")} placeholder="e.g. Customer Experience" aria-label="From name" />
            </label>
            <label>
              Reply-to (optional)
              <input type="email" value={form.replyTo} onChange={set("replyTo")} aria-label="Reply-to" />
            </label>
          </div>
          <fieldset className="card">
            <legend>Server login{editing !== "new" ? " (leave blank to keep)" : ""}</legend>
            <div className="grid-2">
              <label>
                SMTP host{!custom && preset?.host ? ` (default ${preset.host})` : ""}
                <input required={custom && editing === "new"} value={form.host} onChange={set("host")} placeholder={preset?.host ?? "smtp.example.com"} aria-label="SMTP host" />
              </label>
              <label>
                Port{!custom && preset?.port ? ` (default ${preset.port})` : ""}
                <input type="number" min={1} max={65535} value={form.port} onChange={set("port")} placeholder={String(preset?.port ?? 587)} aria-label="SMTP port" />
              </label>
              <label>
                User
                <input value={form.user} onChange={set("user")} placeholder={editing === "new" ? "Usually your email address" : ""} aria-label="SMTP user" autoComplete="off" />
              </label>
              <label>
                Password or app password
                <input type="password" value={form.pass} onChange={set("pass")} autoComplete="new-password" aria-label="SMTP password" />
              </label>
            </div>
            <label className="check small">
              <input type="checkbox" checked={form.secure} onChange={set("secure")} /> TLS from the start (port 465); off = STARTTLS (587) or none
            </label>
            <p className="muted small">Stored encrypted on the server and never shown again.</p>
          </fieldset>
          <div className="grid-2">
            <label>
              Emails per minute
              <input type="number" min={1} max={1000} value={form.ratePerMinute} onChange={set("ratePerMinute")} aria-label="Emails per minute" />
            </label>
            <label>
              Daily limit (optional)
              <input type="number" min={1} value={form.dailyLimit} onChange={set("dailyLimit")} placeholder="Gmail: about 500" aria-label="Daily limit" />
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={form.isDefault} onChange={set("isDefault")} /> Default account for new campaigns
          </label>
          <div className="row">
            <button className="primary" disabled={busy}>
              {editing === "new" ? "Add account" : "Save"}
            </button>
            <button type="button" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
