/** Campaign list and the form for a new (or draft) invitation campaign. */
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { errorText, tool, type SurveyRow } from "../../api";
import { useCan } from "../../auth";
import { fmtDate } from "../../util";
import { Messages, QueueCounts, useLoad, type Campaign, type ContactList, type MailAccount } from "./shared";
import { Send } from "lucide-react";
import { EmptyState } from "../ui";

export const DEFAULT_BODY = `<p>Hi {{first_name}},</p>
<p>We'd love to hear about your experience. The survey takes about 2 minutes.</p>
<p><a href="{{survey_link}}">Start the survey</a></p>
<p>Thank you!</p>`;

export const MERGE_TAGS = ["{{survey_link}}", "{{first_name}}", "{{name}}", "{{email}}", "{{contact.<column>}}", "{{unsubscribe_link}}"];

export function Campaigns() {
  const canEdit = useCan("editor");
  const [params] = useSearchParams();
  const surveyFilter = params.get("survey") ?? "";
  const campaigns = useLoad(() => tool<Campaign[]>("list_campaigns", surveyFilter ? { surveyId: surveyFilter } : {}), [surveyFilter], []);
  const [creating, setCreating] = useState(params.get("new") === "1");

  return (
    <div>
      <Messages error={campaigns.error} />
      {surveyFilter && (
        <p className="small">
          Campaigns for <span className="mono">{surveyFilter}</span> · <Link to="/email/campaigns">show all</Link>
        </p>
      )}
      <table className="table scroll-sm" aria-label="Campaigns">
        <thead>
          <tr>
            <th>Subject</th>
            <th className="hide-sm">Survey</th>
            <th className="hide-sm">List</th>
            <th>Status</th>
            <th>Emails</th>
            <th className="hide-sm">Created</th>
          </tr>
        </thead>
        <tbody>
          {campaigns.data.map((c) => (
            <tr key={c.id}>
              <td>
                <Link className="title-link" to={`/email/campaigns/${c.id}`}>
                  {c.subject}
                </Link>
              </td>
              <td className="hide-sm mono small">{c.surveyId}</td>
              <td className="hide-sm">{c.listName ?? "–"}</td>
              <td>
                <span className={`pill pill-c-${c.status}`}>{c.status}</span>
              </td>
              <td>
                <QueueCounts stats={c.stats} />
              </td>
              <td className="hide-sm small">{fmtDate(c.createdAt)}</td>
            </tr>
          ))}
          {campaigns.loaded && !campaigns.data.length && (
            <tr>
              <td colSpan={6} className="center">
                <EmptyState icon={Send} title="No campaigns yet.">
                  Publish a survey, import contacts, add a mail account, then create a campaign.
                </EmptyState>
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {canEdit && !creating && (
        <button className="primary" onClick={() => setCreating(true)}>
          New campaign
        </button>
      )}
      {creating && <CampaignForm surveyId={surveyFilter} onCancel={() => setCreating(false)} />}
    </div>
  );
}

/** New campaign, or edit a draft (campaign given). */
export function CampaignForm({ campaign, surveyId, onCancel, onSaved }: { campaign?: Campaign; surveyId?: string; onCancel: () => void; onSaved?: () => void }) {
  const navigate = useNavigate();
  const surveys = useLoad(() => tool<SurveyRow[]>("list_surveys", {}), [], []);
  const lists = useLoad(() => tool<ContactList[]>("list_contact_lists"), [], []);
  const accounts = useLoad(() => tool<MailAccount[]>("list_mail_accounts"), [], []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const toLocal = (iso: string | null | undefined) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : "");
  const [f, setF] = useState({
    surveyId: campaign?.surveyId ?? surveyId ?? "",
    listId: campaign?.listId ?? "",
    accountId: campaign?.accountId ?? "",
    subject: campaign?.subject ?? "",
    bodyHtml: campaign?.bodyHtml ?? DEFAULT_BODY,
    sendAt: toLocal(campaign?.sendAt),
    reminderDays: campaign?.reminders[0] ? String(campaign.reminders[0].afterDays) : "",
  });
  const open = surveys.data.filter((s) => s.status === "open");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    const args = {
      listId: f.listId,
      ...(f.accountId ? { accountId: f.accountId } : {}),
      subject: f.subject,
      bodyHtml: f.bodyHtml,
      reminders: f.reminderDays ? [{ afterDays: Number(f.reminderDays) }] : [],
    };
    try {
      if (campaign) {
        await tool("update_campaign", { campaignId: campaign.id, ...args, sendAt: f.sendAt ? new Date(f.sendAt).toISOString() : null });
        onSaved?.();
      } else {
        const r = await tool<{ campaignId: string }>("create_campaign", { surveyId: f.surveyId, ...args, ...(f.sendAt ? { sendAt: new Date(f.sendAt).toISOString() } : {}) });
        navigate(`/email/campaigns/${r.campaignId}`);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card stack" onSubmit={save} aria-label={campaign ? "Edit campaign" : "New campaign"}>
      <h2>{campaign ? "Edit draft" : "New campaign"}</h2>
      {!campaign && surveys.loaded && !open.length && <p className="notice">No survey is open for responses. Publish one first.</p>}
      {accounts.loaded && !accounts.data.length && (
        <p className="notice">
          No mail account yet: <Link to="/email/accounts">add one</Link>.
        </p>
      )}
      <div className="grid-3">
        <label>
          Survey
          <select required value={f.surveyId} disabled={!!campaign} onChange={set("surveyId")} aria-label="Survey">
            <option value="">Choose…</option>
            {(campaign ? surveys.data : open).map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          Contact list
          <select required value={f.listId} onChange={set("listId")} aria-label="Contact list">
            <option value="">Choose…</option>
            {lists.data.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} ({l.members})
              </option>
            ))}
          </select>
        </label>
        <label>
          Send from
          <select value={f.accountId} onChange={set("accountId")} aria-label="Mail account">
            <option value="">Default account</option>
            {accounts.data.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.fromEmail})
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Subject
        <input required value={f.subject} onChange={set("subject")} placeholder="{{first_name}}, two minutes for us?" aria-label="Subject" />
      </label>
      <label>
        Email (HTML)
        <textarea required rows={8} className="mono" value={f.bodyHtml} onChange={set("bodyHtml")} aria-label="Email body" />
      </label>
      <p className="muted small">
        Merge tags: {MERGE_TAGS.map((t) => <code key={t}>{t}</code>).reduce<ReactNode[]>((a, c, i) => (i ? [...a, " ", c] : [c]), [])}. An unsubscribe link is added if you leave it out.
      </p>
      <div className="grid-2">
        <label>
          Send at (optional; empty = when you press Send)
          <input type="datetime-local" value={f.sendAt} onChange={set("sendAt")} aria-label="Send at" />
        </label>
        <label>
          Planned reminder after (days, optional)
          <input type="number" min={1} max={60} value={f.reminderDays} onChange={set("reminderDays")} aria-label="Reminder after days" />
        </label>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button className="primary" disabled={busy}>
          {campaign ? "Save draft" : "Create draft"}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <span className="muted small">Nothing is sent until you preview it and press Send.</span>
      </div>
    </form>
  );
}
