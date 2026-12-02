/**
 * API keys (HTTP API, Authorization: Bearer wxk_...) and MCP access tokens
 * (remote MCP at /mcp, Bearer wxm_...): create with a role and an optional
 * expiry, see when each was last used, revoke. A token is shown once.
 */
import { useState, type FormEvent } from "react";
import { api, type Role } from "../../api";
import { Messages, useAction, useLoad } from "../../components/email/shared";
import { fmtDate } from "../../util";

interface Token {
  id: string;
  name: string;
  kind: "api" | "mcp";
  role: Role;
  prefix: string | null;
  createdAt: string;
  createdBy: string | null;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

export function Tokens() {
  const [showRevoked, setShowRevoked] = useState(false);
  const list = useLoad(() => api<Token[]>("GET", `/api/admin/tokens${showRevoked ? "?revoked=1" : ""}`), [showRevoked], []);
  const a = useAction(list.reload);
  const [form, setForm] = useState({ name: "", kind: "mcp" as "api" | "mcp", role: "editor" as Role, expires: "", personalData: "", surveys: "" });
  const [created, setCreated] = useState<{ token: string; row: Token; mcpUrl: string } | null>(null);

  const create = (e: FormEvent) => {
    e.preventDefault();
    void a.run(async () => {
      const r = await api<{ token: string; row: Token; mcpUrl: string }>("POST", "/api/admin/tokens", { name: form.name, kind: form.kind, role: form.role, expiresAt: form.expires ? new Date(`${form.expires}T23:59:59`).toISOString() : null, personalData: form.personalData || null, surveyIds: form.surveys.trim() ? form.surveys.split(",").map((x) => x.trim()).filter(Boolean) : null });
      setCreated(r);
      setForm({ ...form, name: "" });
    });
  };

  const mcpConfig = (c: { token: string; mcpUrl: string }) =>
    JSON.stringify({ mcpServers: { wexmira: { type: "http", url: c.mcpUrl, headers: { Authorization: `Bearer ${c.token}` } } } }, null, 2);

  return (
    <div>
      <h1>API keys &amp; MCP tokens</h1>
      <p className="muted">
        API keys call the HTTP API (<code>Authorization: Bearer wxk_…</code>). MCP tokens let coding agents (Claude Code, Antigravity, Codex CLI) use Wexmira over the network at <code>/mcp</code>; the tools they see follow the token's role. Agents on this computer can also use
        the stdio server without a token (README › MCP).
      </p>
      <Messages error={list.error || a.error} notice={a.notice} />
      {created && (
        <section className="card created-token" aria-label="New token">
          <h2>{created.row.kind === "mcp" ? "MCP token" : "API key"} “{created.row.name}” created</h2>
          <p className="warn small">Copy it now: it is shown only once.</p>
          <div className="row">
            <input readOnly value={created.token} className="mono wide" aria-label="New token value" onFocus={(e) => e.target.select()} />
            <button onClick={() => void navigator.clipboard?.writeText(created.token)}>Copy</button>
          </div>
          {created.row.kind === "mcp" ? (
            <>
              <h4>Claude Code</h4>
              <pre>{`claude mcp add --transport http wexmira ${created.mcpUrl} --header "Authorization: Bearer ${created.token}"`}</pre>
              <h4>Other MCP clients (Antigravity, Cursor, …): mcp config</h4>
              <pre>{mcpConfig(created)}</pre>
            </>
          ) : (
            <pre>{`curl -H "Authorization: Bearer ${created.token}" ${location.origin}/api/surveys`}</pre>
          )}
          <button className="ghost" onClick={() => setCreated(null)}>
            Done
          </button>
        </section>
      )}
      <form className="card inline-form" onSubmit={create} aria-label="Create token">
        <h2>New token</h2>
        <input required placeholder="Name, e.g. Claude Code on my laptop" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label="Token name" maxLength={120} />
        <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as "api" | "mcp" })} aria-label="Token kind">
          <option value="mcp">MCP token</option>
          <option value="api">API key</option>
        </select>
        <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })} aria-label="Token role">
          <option value="viewer">viewer</option>
          <option value="editor">editor</option>
          <option value="admin">admin</option>
        </select>
        <select value={form.personalData} onChange={(e) => setForm({ ...form, personalData: e.target.value })} aria-label="Personal data the token sees" title="Data an AI agent reads is sent to its model provider">
          <option value="">personal data: default</option>
          <option value="redacted">personal data: redacted</option>
          <option value="pseudonymised">personal data: pseudonymised</option>
          <option value="full">personal data: full</option>
        </select>
        <input placeholder="Only surveys (ids, comma separated)" value={form.surveys} onChange={(e) => setForm({ ...form, surveys: e.target.value })} aria-label="Only these surveys" />
        <label className="small row">
          Expires
          <input type="date" value={form.expires} onChange={(e) => setForm({ ...form, expires: e.target.value })} aria-label="Expires on" />
        </label>
        <button className="primary" disabled={a.busy}>
          Create
        </button>
      </form>
      <label className="check small">
        <input type="checkbox" checked={showRevoked} onChange={(e) => setShowRevoked(e.target.checked)} /> Show revoked
      </label>
      <div className="table-scroll">
        <table className="table" aria-label="Tokens">
          <thead>
            <tr>
              <th>Name</th>
              <th>Kind</th>
              <th>Role</th>
              <th>Token</th>
              <th>Created</th>
              <th>Last used</th>
              <th>Expires</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.data.map((t) => {
              const expired = !!t.expiresAt && t.expiresAt < new Date().toISOString();
              return (
                <tr key={t.id} className={t.revokedAt || expired ? "dim" : ""}>
                  <td>{t.name}</td>
                  <td>{t.kind === "mcp" ? "MCP" : "API"}</td>
                  <td>
                    <span className={`role role-${t.role}`}>{t.role}</span>
                  </td>
                  <td className="mono small">{t.prefix}…</td>
                  <td className="small">
                    {fmtDate(t.createdAt)}
                    {t.createdBy && <div className="muted">{t.createdBy}</div>}
                  </td>
                  <td className="small">{t.lastUsedAt ? fmtDate(t.lastUsedAt) : <span className="muted">never</span>}</td>
                  <td className="small">{t.revokedAt ? <span className="bad">revoked {fmtDate(t.revokedAt)}</span> : t.expiresAt ? <span className={expired ? "bad" : ""}>{fmtDate(t.expiresAt)}</span> : <span className="muted">never</span>}</td>
                  <td className="actions">
                    {!t.revokedAt && (
                      <button className="ghost danger" onClick={() => confirm(`Revoke “${t.name}”? Anything using it stops working at once.`) && a.run(() => api("DELETE", `/api/admin/tokens/${t.id}`), `Revoked “${t.name}”.`)}>
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {!list.data.length && (
              <tr>
                <td colSpan={8} className="muted center">
                  No tokens yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
