/**
 * Database: the engine in use, migrations and row counts; a connection form
 * for SQLite, PostgreSQL, MySQL, MariaDB, SQL Server and CockroachDB with a
 * Test button; copying all data to the tested database (switching engines);
 * JSON backup download and restore.
 */
import { useState, type FormEvent } from "react";
import { api, errorText } from "../../api";
import { Messages, useLoad } from "../../components/email/shared";
import { fmtDate } from "../../util";

interface DbInfo {
  engine: string;
  target: string;
  version: string;
  configuredBy: string;
  migrations: { applied: number[]; latest: number; pending: number[]; list: { id: number; appliedAt: string }[] };
  tables: Record<string, number>;
  engines: { engine: string; label: string; template: string; port: number | null }[];
  secretsConfigured: boolean;
}
interface Check {
  ok: boolean;
  engine: string | null;
  target: string;
  version?: string;
  contents?: "empty" | "wexmira" | "other";
  migrations?: number[];
  latestMigration: number;
  ms: number;
  error?: string;
  envLine: string;
}

const MIGRATION_NAMES: Record<number, string> = {
  1: "Surveys, versions, responses, quotas, contacts, email queue, audit log",
  2: "Comments and response metadata",
  3: "Users and sign-in sessions",
  4: "Personal survey links",
  5: "Settings, version history, draft checkpoints, API keys and MCP tokens",
  6: "Media library, saved themes and design templates",
  7: "Read-only dashboard links",
  8: "GDPR: consent records, privacy requests, erasure ledger, breaches, retention, data flows, survey access, 2FA, audit hash chain",
};

export function Database() {
  const info = useLoad<DbInfo | null>(() => api<DbInfo>("GET", "/api/admin/database"), [], null);
  const [form, setForm] = useState<Record<string, string | boolean>>({ engine: "postgres", host: "localhost", port: "", database: "wexmira", user: "", password: "", ssl: false, path: "", url: "" });
  const [useUrl, setUseUrl] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  const [copy, setCopy] = useState<{ target: string; tables: Record<string, number>; envLine: string; next: string[] } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const d = info.data;
  const engine = d?.engines.find((e) => e.engine === form.engine);

  const payload = () => (useUrl ? { url: form.url } : { ...form, url: undefined, port: form.port === "" ? undefined : Number(form.port) });
  const run = async (what: string, fn: () => Promise<void>) => {
    setError("");
    setNotice("");
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy("");
    }
  };
  const test = (e: FormEvent) => {
    e.preventDefault();
    setCopy(null);
    void run("test", async () => setCheck(await api<Check>("POST", "/api/admin/database/test", payload())));
  };
  const copyTo = () =>
    confirm(`Copy every survey, response, contact, user and setting into ${check!.target}? Nothing changes in the current database.`) &&
    void run("copy", async () => {
      setCopy(await api("POST", "/api/admin/database/copy", payload()));
      await info.reload();
    });

  const restore = (file: File) =>
    void run("restore", async () => {
      const typed = prompt(`Restore ${file.name}? EVERY table is replaced by the backup and everyone is signed out (a safety backup of the current data is saved first). Type RESTORE to continue.`);
      if (typed !== "RESTORE") return setNotice("Restore cancelled.");
      const text = await file.text();
      const r = await fetch("/api/admin/database/restore?confirm=RESTORE", { method: "POST", headers: { "content-type": "application/json" }, body: text, credentials: "same-origin" });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
      alert(`Restored. Safety backup of the old data: ${body.safetyBackup}. Sign in again.`);
      location.reload();
    });

  return (
    <div>
      <h1>Database</h1>
      <Messages error={info.error || error} notice={notice} />
      {d && (
        <div className="grid-2">
          <section className="card" aria-label="Current database">
            <h2>In use</h2>
            <dl className="kv">
              <dt>Engine</dt>
              <dd>
                <b>{d.engine}</b> <span className="muted small">{d.version}</span>
              </dd>
              <dt>Connection</dt>
              <dd className="mono small">{d.target}</dd>
              <dt>Set by</dt>
              <dd className="mono small">{d.configuredBy}</dd>
              <dt>Migrations</dt>
              <dd>
                {d.migrations.pending.length ? <span className="bad">{d.migrations.pending.length} pending</span> : <span className="ok">✓ up to date</span>} ({d.migrations.applied.length} of {d.migrations.latest})
              </dd>
            </dl>
            <table className="table compact" aria-label="Migrations">
              <tbody>
                {d.migrations.list.map((m) => (
                  <tr key={m.id}>
                    <td>#{m.id}</td>
                    <td className="small">{MIGRATION_NAMES[m.id] ?? ""}</td>
                    <td className="small muted">{fmtDate(m.appliedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section className="card" aria-label="Rows per table">
            <h2>Rows per table</h2>
            <table className="table compact">
              <tbody>
                {Object.entries(d.tables).map(([t, n]) => (
                  <tr key={t}>
                    <td className="mono small">{t}</td>
                    <td className="num">{n.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="card" aria-label="Backup and restore">
            <h2>Backup and restore</h2>
            <p className="small muted">A JSON file with every table, readable by any engine. Mail passwords stay encrypted (restore with the same WEXMIRA_SECRET). Sign-in sessions are not included.</p>
            <div className="row wrap">
              <a className="button primary" href="/api/admin/database/backup" download>
                Download backup
              </a>
              <label className="button file-button">
                Restore from a backup…
                <input type="file" accept="application/json,.json" aria-label="Backup file to restore" onChange={(e) => e.target.files?.[0] && restore(e.target.files[0])} />
              </label>
            </div>
            {busy === "restore" && <p className="muted">Restoring…</p>}
          </section>

          <form className="card" aria-label="Connection settings" onSubmit={test}>
            <h2>Connect another database</h2>
            <p className="small muted">Test a connection, then copy all data into it to switch engines. The server keeps using the current database until you change WEXMIRA_DB_URL and restart.</p>
            <label className="check">
              <input type="checkbox" checked={useUrl} onChange={(e) => setUseUrl(e.target.checked)} /> Enter a connection URL instead
            </label>
            {useUrl ? (
              <label>
                Connection URL
                <input value={String(form.url)} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="postgres://user:password@host:5432/wexmira" className="wide" />
              </label>
            ) : (
              <div className="form-grid">
                <label>
                  Engine
                  <select value={String(form.engine)} onChange={(e) => setForm({ ...form, engine: e.target.value, port: "" })}>
                    {d.engines.map((e) => (
                      <option key={e.engine} value={e.engine}>
                        {e.label}
                      </option>
                    ))}
                  </select>
                </label>
                {form.engine === "sqlite" ? (
                  <label>
                    File path
                    <input value={String(form.path)} onChange={(e) => setForm({ ...form, path: e.target.value })} placeholder="./wexmira.db" />
                  </label>
                ) : (
                  <>
                    <label>
                      Host
                      <input value={String(form.host)} onChange={(e) => setForm({ ...form, host: e.target.value })} />
                    </label>
                    <label>
                      Port
                      <input value={String(form.port)} onChange={(e) => setForm({ ...form, port: e.target.value })} placeholder={String(engine?.port ?? "")} inputMode="numeric" />
                    </label>
                    <label>
                      Database
                      <input value={String(form.database)} onChange={(e) => setForm({ ...form, database: e.target.value })} />
                    </label>
                    <label>
                      User
                      <input value={String(form.user)} onChange={(e) => setForm({ ...form, user: e.target.value })} autoComplete="off" />
                    </label>
                    <label>
                      Password
                      <input type="password" value={String(form.password)} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" />
                    </label>
                    <label className="check">
                      <input type="checkbox" checked={!!form.ssl} onChange={(e) => setForm({ ...form, ssl: e.target.checked })} /> Use TLS/SSL
                    </label>
                  </>
                )}
              </div>
            )}
            {engine && !useUrl && <p className="small muted mono">{engine.template}</p>}
            <div className="row">
              <button className="primary" disabled={!!busy}>
                {busy === "test" ? "Testing…" : "Test connection"}
              </button>
              {check?.ok && check.contents !== "other" && (
                <button type="button" disabled={!!busy || check.target === d.target} onClick={copyTo}>
                  {busy === "copy" ? "Copying…" : "Copy all data to this database"}
                </button>
              )}
            </div>
            {check && (
              <div className={check.ok ? "success" : "error"} role="status" aria-label="Connection result">
                {check.ok ? (
                  <>
                    ✓ Connected to {check.engine} ({check.version}) in {check.ms} ms.{" "}
                    {check.contents === "empty" ? "The database is empty: ready for a copy." : check.contents === "wexmira" ? `It already has Wexmira tables (migrations ${check.migrations?.join(", ")}).` : "It has other tables: use an empty database for Wexmira."}
                  </>
                ) : (
                  <>✗ {check.error}</>
                )}
              </div>
            )}
          </form>
        </div>
      )}
      {copy && (
        <section className="card" aria-label="Copy result">
          <h2>Copied to {copy.target}</h2>
          <p className="small">
            {Object.entries(copy.tables)
              .filter(([, n]) => n)
              .map(([t, n]) => `${t} ${n}`)
              .join(" · ")}
          </p>
          <h3>Switch to it</h3>
          <ol>
            {copy.next.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
          <pre>{copy.envLine}</pre>
          <p className="muted small">The password is hidden here: write the real one in .env.</p>
        </section>
      )}
      <section className="card" aria-label="Switching engines">
        <h2>Switching engines step by step</h2>
        <ol className="small">
          <li>Create an empty database on the new server (e.g. <code>createdb wexmira</code>) and a user that may create tables.</li>
          <li>Fill in the form above and press Test connection.</li>
          <li>Press Copy all data (best while no one is answering: close surveys first). Wexmira creates the tables and checks the row counts.</li>
          <li>
            Set <code>WEXMIRA_DB_URL</code> in <code>.env</code> to the new URL, keep <code>WEXMIRA_SECRET</code> the same and restart. MCP clients need the same URL.
          </li>
          <li>Keep the old database (or a backup) until you have checked everything.</li>
        </ol>
        <p className="muted small">Without the web app: <code>npm run db:copy -- &lt;target URL&gt;</code> does the same copy from the command line. See docs/DATABASES.md.</p>
      </section>
    </div>
  );
}
