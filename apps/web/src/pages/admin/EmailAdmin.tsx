/**
 * Email administration: the sending accounts (SMTP, Gmail and the other
 * presets, with a test email), the whole queue (filter, retry, cancel,
 * failed list, pause all sending), sending limits and defaults, bounce and
 * unsubscribe handling.
 */
import { useState } from "react";
import { Link } from "react-router";
import { api, tool } from "../../api";
import { Accounts } from "../../components/email/Accounts";
import { Messages, QueueCounts, useAction, useLoad, type QueueItem } from "../../components/email/shared";
import { fmtDate } from "../../util";
import { SettingsForm, type SettingView } from "./SettingsForm";

const LISTS = ["all", "failed", "queued", "sending", "sent", "suppressed", "cancelled"] as const;

export function EmailAdmin() {
  return (
    <div>
      <h1>Email</h1>
      <p className="muted">Invitations go out through your own mail server. Campaigns are run from Email › Campaigns; here you manage the accounts, the queue and the rules.</p>
      <Queue />
      <h2>Mail accounts</h2>
      <Accounts />
      <SettingsForm group="email" only={["email.maxAttempts", "email.defaultRatePerMinute", "email.defaultDailyLimit", "email.defaultFromName", "email.defaultReplyTo"]} title="Sending limits and defaults" />
      <SettingsForm group="email" only={["email.suppressHardBounces", "email.listUnsubscribe", "email.bounceWebhookSecret"]} title="Bounces and unsubscribes" />
      <p className="small muted">
        Bounce webhook: <code>POST {location.origin}/api/hooks/bounce?secret=…</code> with <code>{'{"email":"…","type":"bounce"|"complaint"}'}</code>. Unsubscribed and bounced addresses: <Link to="/email/unsubscribes">Email › Unsubscribes</Link>.
      </p>
    </div>
  );
}

function Queue() {
  const [list, setList] = useState<(typeof LISTS)[number]>("failed");
  const q = useLoad(() => tool<{ stats: Record<string, number>; rows: QueueItem[] }>("email_queue_status", { list, limit: 100 }), [list], { stats: {}, rows: [] });
  const paused = useLoad(async () => (await api<{ settings: SettingView[] }>("GET", "/api/admin/settings?group=email")).settings.find((s) => s.key === "email.queuePaused")?.value === true, [], false);
  const reload = async () => {
    await Promise.all([q.reload(), paused.reload()]);
  };
  const a = useAction(reload);
  return (
    <section className="card" aria-label="Email queue">
      <div className="card-head">
        <h2>Queue</h2>
        <QueueCounts stats={q.data.stats} />
        <span className="spacer" />
        {paused.data ? <span className="pill pill-closed">sending paused</span> : <span className="pill pill-open">sending</span>}
        <button onClick={() => a.run(() => api("PATCH", "/api/admin/settings", { "email.queuePaused": paused.data ? null : true }), paused.data ? "Sending resumed." : "All sending paused; emails wait in the queue.")}>
          {paused.data ? "Resume sending" : "Pause all sending"}
        </button>
        <button disabled={!q.data.stats.failed} onClick={() => a.run(() => tool("retry_failed_emails", {}), (r: { retried: number; skippedSuppressed: number }) => `${r.retried} failed emails queued again${r.skippedSuppressed ? `, ${r.skippedSuppressed} suppressed skipped` : ""}.`)}>
          Retry all failed
        </button>
        <button onClick={() => a.run(() => tool("process_email_queue", {}), (r: { sent: number; failed: number; deferred: number }) => `Worker pass: ${r.sent} sent, ${r.failed} failed, ${r.deferred} deferred.`)}>Send due now</button>
      </div>
      <Messages error={q.error || a.error} notice={a.notice} />
      <div className="row wrap" role="group" aria-label="Queue filter">
        {LISTS.map((l) => (
          <label key={l} className={`chip ${list === l ? "on" : ""}`}>
            <input type="radio" name="qlist" checked={list === l} onChange={() => setList(l)} />
            {l} {l !== "all" && <span className="count">{q.data.stats[l] ?? 0}</span>}
          </label>
        ))}
      </div>
      <div className="table-scroll">
        <table className="table compact" aria-label="Queued emails">
          <thead>
            <tr>
              <th>To</th>
              <th>Kind</th>
              <th>Status</th>
              <th>Attempts</th>
              <th>Next try / sent</th>
              <th>Last error</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {q.data.rows.map((r) => (
              <tr key={r.id}>
                <td>{r.to}</td>
                <td className="small">
                  {r.kind}
                  {r.campaignId && (
                    <>
                      {" "}
                      <Link to={`/email/campaigns/${r.campaignId}`} className="small">
                        campaign
                      </Link>
                    </>
                  )}
                </td>
                <td>
                  <span className={`qc qc-${r.status}`}>{r.status}</span>
                </td>
                <td className="num">{r.attempts}</td>
                <td className="small">{r.sentAt ? fmtDate(r.sentAt) : fmtDate(r.nextAttemptAt)}</td>
                <td className="small cell" title={r.lastError ?? ""}>
                  {r.lastError ?? ""}
                </td>
                <td className="actions">
                  {r.status === "failed" && (
                    <button className="ghost small" onClick={() => a.run(() => tool("retry_failed_emails", { queueId: r.id }), `Queued ${r.to} again.`)}>
                      Retry
                    </button>
                  )}
                  {r.status === "queued" && (
                    <button className="ghost small danger" onClick={() => a.run(() => tool("cancel_email", { queueId: r.id }), `Cancelled the email to ${r.to}.`)}>
                      Cancel
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!q.data.rows.length && (
              <tr>
                <td colSpan={7} className="muted center">
                  {list === "all" ? "The queue is empty." : `No ${list} emails.`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="muted small">Pause or cancel a whole campaign on its page under Email › Campaigns.</p>
    </section>
  );
}
