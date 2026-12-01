/** System health: versions, uptime, database and migrations, queue sizes, table sizes, memory and disk. */
import { api } from "../../api";
import { Messages, useLoad } from "../../components/email/shared";
import { fmtBytes, fmtDate } from "../../util";
import { uptime } from "./Overview";

interface HealthData {
  app: { name: string; version: string; node: string; platform: string; pid: number };
  uptimeSeconds: number;
  processStartedAt: string;
  database: { engine: string; target: string; version: string; migrations: { applied: number[]; latest: number; pending: number[] } };
  queue: { waiting: number; failed: number; byStatus: Record<string, number>; paused: boolean };
  tables: Record<string, number>;
  memory: { rssBytes: number; heapUsedBytes: number };
  disk: { path: string; freeBytes: number; totalBytes: number } | null;
  secretsConfigured: boolean;
}

export function Health() {
  const h = useLoad<HealthData | null>(() => api<HealthData>("GET", "/api/admin/health"), [], null);
  const d = h.data;
  const diskShare = d?.disk ? d.disk.freeBytes / d.disk.totalBytes : null;
  return (
    <div>
      <div className="page-head">
        <h1>System health</h1>
        <button className="ghost" onClick={() => void h.reload()}>
          Refresh
        </button>
      </div>
      <Messages error={h.error} />
      {d && (
        <div className="grid-3">
          <Card title="Application" ok>
            <Row k="Version" v={`${d.app.name} ${d.app.version}`} />
            <Row k="Node.js" v={d.app.node} />
            <Row k="Platform" v={d.app.platform} />
            <Row k="Up for" v={`${uptime(d.uptimeSeconds)} (since ${fmtDate(d.processStartedAt)})`} />
            <Row k="Secrets key" v={d.secretsConfigured ? "set (mail accounts on)" : "not set: mail accounts and secrets off"} bad={!d.secretsConfigured} />
          </Card>
          <Card title="Database" ok={!d.database.migrations.pending.length}>
            <Row k="Engine" v={`${d.database.engine} ${d.database.version}`} />
            <Row k="Connection" v={d.database.target} mono />
            <Row k="Migrations" v={d.database.migrations.pending.length ? `${d.database.migrations.pending.length} pending` : `all ${d.database.migrations.latest} applied`} bad={d.database.migrations.pending.length > 0} />
          </Card>
          <Card title="Email queue" ok={!d.queue.failed && !d.queue.paused}>
            <Row k="Waiting" v={String(d.queue.waiting)} />
            <Row k="Failed" v={String(d.queue.failed)} bad={d.queue.failed > 0} />
            <Row k="Sent" v={String(d.queue.byStatus.sent ?? 0)} />
            <Row k="Sending" v={d.queue.paused ? "paused by an admin" : "on"} bad={d.queue.paused} />
          </Card>
          <Card title="Resources" ok={diskShare === null || diskShare > 0.1}>
            <Row k="Memory (RSS)" v={fmtBytes(d.memory.rssBytes)} />
            <Row k="Heap used" v={fmtBytes(d.memory.heapUsedBytes)} />
            {d.disk && <Row k="Free disk" v={`${fmtBytes(d.disk.freeBytes)} of ${fmtBytes(d.disk.totalBytes)} (${Math.round(diskShare! * 100)}%)`} bad={diskShare! < 0.1} />}
          </Card>
          <Card title="Rows per table" ok>
            {Object.entries(d.tables).map(([t, n]) => (
              <Row key={t} k={t} v={n.toLocaleString()} />
            ))}
          </Card>
        </div>
      )}
    </div>
  );
}

function Card({ title, ok, children }: { title: string; ok: boolean; children: React.ReactNode }) {
  return (
    <section className="card health-card" aria-label={title}>
      <div className="card-head">
        <h2>{title}</h2>
        <span className="spacer" />
        {ok ? <span className="ok">● ok</span> : <span className="warn">● check</span>}
      </div>
      <dl className="kv">{children}</dl>
    </section>
  );
}

function Row({ k, v, bad, mono }: { k: string; v: string; bad?: boolean; mono?: boolean }) {
  return (
    <>
      <dt>{k}</dt>
      <dd className={`${bad ? "bad" : ""} ${mono ? "mono small" : ""}`}>{v}</dd>
    </>
  );
}
