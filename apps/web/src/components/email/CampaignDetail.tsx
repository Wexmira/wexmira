/** One campaign: preview, send, pause/resume/cancel, reminders and the email queue with retries. */
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { tool } from "../../api";
import { useCan } from "../../auth";
import { fmtDate } from "../../util";
import { CampaignForm } from "./Campaigns";
import { Messages, QueueCounts, STATUS_ORDER, useAction, useLoad, type Campaign, type QueueItem } from "./shared";
import { SkeletonLines } from "../ui";

export function CampaignDetail() {
  const { cid = "" } = useParams();
  const navigate = useNavigate();
  const canEdit = useCan("editor");
  const isAdmin = useCan("admin");
  const camp = useLoad(() => tool<Campaign>("get_campaign", { campaignId: cid }), [cid], null as Campaign | null);
  const [filter, setFilter] = useState("all");
  const queue = useLoad(() => tool<{ rows: QueueItem[] }>("email_queue_status", { campaignId: cid, list: filter, limit: 200 }).then((r) => r.rows), [cid, filter], []);
  const reload = async () => {
    await Promise.all([camp.reload(), queue.reload()]);
  };
  const { run, error, notice, busy } = useAction(reload);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [remindDays, setRemindDays] = useState("");
  const c = camp.data;

  useEffect(() => {
    tool<{ subject: string; html: string }>("preview_campaign_email", { campaignId: cid })
      .then(setPreview)
      .catch(() => setPreview(null));
  }, [cid, c?.subject, c?.bodyHtml]);

  // While emails are going out, refresh the counts every few seconds.
  const live = c?.status === "sending" || c?.status === "scheduled";
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => void reload(), 4000);
    return () => clearInterval(t);
  }, [live, filter]);

  if (!c) return camp.error ? <Messages error={camp.error} /> : <SkeletonLines lines={5} />;
  const s = c.stats;
  const sent = s.sent ?? 0;
  const willGet = c.recipients ? c.recipients.members - c.recipients.suppressed : 0;

  const send = () =>
    confirm(`Send "${c.subject}" to ${willGet} people on ${c.listName ?? "the list"}${c.sendAt ? ` at ${fmtDate(c.sendAt)}` : " now"}?${c.recipients?.suppressed ? ` (${c.recipients.suppressed} unsubscribed are skipped.)` : ""}`) &&
    run(() => tool<{ queued: number }>("send_campaign", { campaignId: c.id, confirm: true }), (r: { queued: number }) => `${r.queued} invitations queued. They go out at the account's rate limit.`);

  return (
    <div>
      <div className="crumbs">
        <Link to="/email/campaigns">Campaigns</Link> / <span>{c.subject}</span>
      </div>
      <div className="survey-head">
        <div>
          <h2>{c.subject}</h2>
          <div className="meta">
            <span className={`pill pill-c-${c.status}`}>{c.status}</span>
            <span>
              survey <Link to={`/surveys/${encodeURIComponent(c.surveyId)}/collect`}>{c.surveyId}</Link>
            </span>
            <span>list {c.listName ?? "–"}</span>
            <span>from {c.accountName ?? "default account"}</span>
            {c.sendAt && <span>scheduled {fmtDate(c.sendAt)}</span>}
            {c.reminders.length > 0 && <span>reminder after {c.reminders.map((r) => r.afterDays).join(", ")} days</span>}
          </div>
        </div>
        {canEdit && (
          <div className="row wrap">
            {c.status === "draft" && (
              <>
                <button className="primary" disabled={busy || willGet === 0} onClick={send}>
                  Send{c.sendAt ? " (scheduled)" : ""} to {willGet}
                </button>
                <button onClick={() => setEditing(!editing)}>Edit</button>
              </>
            )}
            {(c.status === "sending" || c.status === "scheduled") && <button onClick={() => run(() => tool("control_campaign", { campaignId: c.id, action: "pause" }), "Paused. Queued emails wait.")}>Pause</button>}
            {c.status === "paused" && <button onClick={() => run(() => tool("control_campaign", { campaignId: c.id, action: "resume" }), "Sending again.")}>Resume</button>}
            {["sending", "scheduled", "paused"].includes(c.status) && (
              <button className="danger" onClick={() => confirm("Cancel every email still waiting?") && run(() => tool("control_campaign", { campaignId: c.id, action: "cancel" }), "Cancelled.")}>
                Cancel
              </button>
            )}
            {(s.failed ?? 0) > 0 && <button onClick={() => run(() => tool<{ retried: number }>("retry_failed_emails", { campaignId: c.id }), (r: { retried: number }) => `${r.retried} failed emails queued again.`)}>Retry failed ({s.failed})</button>}
            {["draft", "done", "cancelled"].includes(c.status) && (
              <button className="ghost danger" onClick={() => confirm("Delete this campaign and its email history? Invite links from it stop tracking responses.") && run(() => tool("delete_campaign", { campaignId: c.id, confirm: true }).then(() => navigate("/email/campaigns")))}>
                Delete
              </button>
            )}
            {isAdmin && (s.queued ?? 0) > 0 && <button className="ghost" onClick={() => run(() => tool<{ sent: number }>("process_email_queue"), (r: { sent: number; failed: number; deferred: number }) => `Sent ${r.sent}; ${r.failed} failed (temporary errors are retried automatically)${r.deferred ? `; ${r.deferred} wait for the rate limit` : ""}.`)}>Process queue now</button>}
          </div>
        )}
      </div>
      <Messages error={error || queue.error} notice={notice} />
      {editing && <CampaignForm campaign={c} onCancel={() => setEditing(false)} onSaved={() => (setEditing(false), void reload())} />}

      <div className="grid-3 stats-row">
        <Stat label="Recipients" value={c.status === "draft" ? willGet : sent + (s.queued ?? 0) + (s.sending ?? 0) + (s.failed ?? 0)} />
        <Stat label="Sent" value={sent} />
        <Stat label="Responded" value={s.responded ?? 0} sub={sent ? `${Math.round(((s.responded ?? 0) / sent) * 100)}% of sent` : undefined} />
      </div>
      <p>
        <QueueCounts stats={s} />
      </p>

      {canEdit && sent > 0 && (
        <div className="card inline-form" aria-label="Reminders">
          <h3>Reminder</h3>
          <span className="small">to everyone who got the invitation at least</span>
          <input type="number" min={1} max={60} value={remindDays || String(c.reminders[0]?.afterDays ?? 3)} onChange={(e) => setRemindDays(e.target.value)} aria-label="Remind after days" style={{ width: 70 }} />
          <span className="small">days ago and has not answered or unsubscribed</span>
          <button
            disabled={busy}
            onClick={() =>
              confirm("Queue a reminder for everyone who has not responded?") &&
              run(() => tool<{ queued: number }>("send_reminders", { campaignId: c.id, afterDays: Number(remindDays || c.reminders[0]?.afterDays || 3), confirm: true }), (r: { queued: number }) => (r.queued ? `${r.queued} reminders queued.` : "Nobody needs a reminder yet."))
            }
          >
            Send reminders
          </button>
        </div>
      )}

      <div className="grid-2 campaign-cols">
        <section>
          <div className="filters">
            <h3 className="grow">Emails</h3>
            <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Queue filter">
              <option value="all">all</option>
              {STATUS_ORDER.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </div>
          <table className="table compact" aria-label="Email queue">
            <thead>
              <tr>
                <th>To</th>
                <th>Status</th>
                <th className="hide-sm">When</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {queue.data.map((q) => (
                <tr key={q.id}>
                  <td>
                    {q.to}
                    {q.kind !== "invite" && <span className="badge">{q.kind}</span>}
                    {q.respondedAt && <span className="badge badge-ok">responded</span>}
                  </td>
                  <td>
                    <span className={`qc qc-${q.status}`}>{q.status}</span>
                    {q.attempts > 1 && <span className="muted small"> ×{q.attempts}</span>}
                    {q.lastError && (
                      <div className="small bad" title={q.lastError}>
                        {q.lastError.slice(0, 80)}
                      </div>
                    )}
                  </td>
                  <td className="hide-sm small">{q.sentAt ? `sent ${fmtDate(q.sentAt)}` : q.status === "queued" ? `next try ${fmtDate(q.nextAttemptAt)}` : fmtDate(q.createdAt)}</td>
                  <td className="actions">
                    {canEdit && q.status === "failed" && (
                      <button className="tiny" onClick={() => run(() => tool("retry_failed_emails", { queueId: q.id }), `Retrying ${q.to}.`)}>
                        Retry
                      </button>
                    )}
                    {canEdit && q.status === "queued" && (
                      <button className="tiny" onClick={() => run(() => tool("cancel_email", { queueId: q.id }), `Cancelled the email to ${q.to}.`)}>
                        Cancel
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!queue.data.length && (
                <tr>
                  <td colSpan={4} className="muted">
                    {c.status === "draft" ? "Nothing sent yet." : "No emails with this status."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </section>
        <section aria-label="Email preview">
          <h3>Preview</h3>
          {preview ? (
            <div className="mail-preview">
              <div className="small">
                <b>Subject:</b> {preview.subject}
              </div>
              <iframe title="Email preview" sandbox="" srcDoc={preview.html} />
            </div>
          ) : (
            <p className="muted">No preview.</p>
          )}
        </section>
      </div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: number; sub?: string | undefined }) {
  return (
    <div className="card stat">
      <div className="muted small">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="muted small">{sub}</div>}
    </div>
  );
}
