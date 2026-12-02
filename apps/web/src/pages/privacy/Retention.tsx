/** Retention rules (instance defaults), a dry run, running the purge, the purge log, and encrypted rotated backups. */
import { useState } from "react";
import { Download } from "lucide-react";
import { tool } from "../../api";
import { useAuth } from "../../auth";
import { Messages, useAction, useLoad } from "../../components/email/shared";
import { SettingsForm } from "../admin/SettingsForm";
import { fmtDate } from "../../util";

interface Plan {
  at: string;
  dryRun: boolean;
  items: { key: string; label: string; count: number; surveyId?: string; rule: string }[];
  total: number;
  heldSurveys: string[];
}
interface Run {
  id: string;
  at: string;
  actor: string;
  dryRun: boolean;
  counts: { key: string; count: number; surveyId?: string }[];
}
interface Backups {
  dir?: string;
  retentionDays: number;
  encryptedByDefault: boolean;
  files: { name: string; createdAt: string; encrypted: boolean; size: number; expiresAt: string }[];
  erasedGoneFromBackupsBy: string | null;
}

export function Retention() {
  const { user } = useAuth();
  const runs = useLoad(() => tool<Run[]>("list_retention_runs", { limit: 15 }), [], []);
  const backups = useLoad(() => tool<Backups>("list_backups"), [], null);
  const act = useAction(async () => {
    await runs.reload();
    await backups.reload();
  });
  const [plan, setPlan] = useState<Plan | null>(null);
  return (
    <div>
      <h1>Retention and backups</h1>
      <p className="muted">Personal data is kept no longer than needed. Rules run every day (when turned on): each survey's own rule wins over these defaults, and surveys or contacts on legal hold are skipped. The log keeps counts only.</p>
      <Messages error={act.error || runs.error || backups.error} notice={act.notice} />
      <section className="card" aria-label="Retention preview">
        <div className="card-head">
          <h2>What would be deleted now</h2>
          <span className="spacer" />
          <button onClick={() => void act.run(async () => setPlan(await tool<Plan>("preview_retention_purge")))}>Dry run</button>
          <button
            className="danger"
            disabled={!plan || !plan.total}
            onClick={() => {
              if (!confirm(`Apply the retention rules now? ${plan?.total ?? 0} items are deleted, anonymised or cleared. This can't be undone.`)) return;
              void act.run(async () => setPlan(await tool<Plan>("run_retention_purge", { confirm: true })), "Retention rules applied");
            }}
          >
            Run now
          </button>
        </div>
        {plan ? (
          <>
            <p className="small muted">
              {plan.dryRun ? "Dry run" : "Applied"} {fmtDate(plan.at)}: {plan.total} items{plan.heldSurveys.length ? `; on legal hold: ${plan.heldSurveys.join(", ")}` : ""}.
            </p>
            <table className="table compact">
              <tbody>
                {plan.items.map((i, k) => (
                  <tr key={k}>
                    <td>{i.label}</td>
                    <td className="num">{i.count}</td>
                    <td className="small">{i.surveyId ?? "all"}</td>
                    <td className="small muted">{i.rule}</td>
                  </tr>
                ))}
                {!plan.items.length && (
                  <tr>
                    <td className="muted">Nothing is due.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </>
        ) : (
          <p className="muted small">Run a dry run to see what the rules would remove now.</p>
        )}
      </section>
      <section className="card" aria-label="Retention log">
        <h2>Retention log</h2>
        <table className="table compact">
          <tbody>
            {runs.data.map((r) => (
              <tr key={r.id}>
                <td>{fmtDate(r.at)}</td>
                <td>{r.dryRun ? <span className="pill">dry run</span> : <span className="pill pill-open">applied</span>}</td>
                <td className="small">{r.actor}</td>
                <td className="small">{r.counts.map((c) => `${c.count} ${c.key.replace(/_/g, " ")}`).join(", ") || "nothing due"}</td>
              </tr>
            ))}
            {!runs.data.length && (
              <tr>
                <td className="muted">No runs yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
      <section className="card" aria-label="Backups">
        <div className="card-head">
          <h2>Backups</h2>
          {backups.data && <span className={`pill ${backups.data.encryptedByDefault ? "pill-open" : "pill-draft"}`}>{backups.data.encryptedByDefault ? "encrypted" : "not encrypted"}</span>}
          <span className="spacer" />
          <button onClick={() => void act.run(() => tool<{ name: string }>("create_backup"), (r: { name: string; rotated: string[] }) => `Backup ${r.name} written${r.rotated.length ? `; ${r.rotated.length} old file(s) deleted` : ""}`)}>Back up now</button>
        </div>
        {backups.data && (
          <>
            <p className="small muted">
              Kept {backups.data.retentionDays} days{backups.data.dir ? ` in ${backups.data.dir}` : ""}.{" "}
              {backups.data.erasedGoneFromBackupsBy ? `Data erased today is gone from every backup file by ${fmtDate(backups.data.erasedGoneFromBackupsBy)}; restoring a backup replays all erasures.` : "No backup files yet."}
            </p>
            <table className="table compact">
              <tbody>
                {backups.data.files.map((f) => (
                  <tr key={f.name}>
                    <td className="small">{f.name}</td>
                    <td>{fmtDate(f.createdAt)}</td>
                    <td>{f.encrypted ? "encrypted" : "plain"}</td>
                    <td className="num">{Math.round(f.size / 1024)} KB</td>
                    <td className="small muted">deleted {fmtDate(f.expiresAt)}</td>
                    <td>
                      {user?.role === "admin" && (
                        <a className="button ghost" href={`/api/privacy/backups/${encodeURIComponent(f.name)}`} aria-label={`Download ${f.name}`}>
                          <Download size={14} />
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>
      <SettingsForm group="privacy" title="Retention and backup settings" only={["privacy.retentionAuto", "privacy.responsesDays", "privacy.partialsDays", "privacy.ipDays", "privacy.exportsHours", "privacy.mailBodiesDays", "privacy.mailMetaDays", "privacy.contactsInactiveDays", "privacy.auditDays", "privacy.requestsYears", "privacy.vacuumAfterErase", "privacy.backupAuto", "privacy.backupRetentionDays", "privacy.backupEncrypt", "privacy.backupDir"]} />
    </div>
  );
}
