/** The breach register (GDPR Art. 33-34): every breach with its 72-hour clock, scope from the audit log and notice drafts. */
import { useState, type FormEvent } from "react";
import { Download } from "lucide-react";
import { tool } from "../../api";
import { Messages, useAction, useLoad } from "../../components/email/shared";
import { fmtDate } from "../../util";

interface Breach {
  id: string;
  title: string;
  description: string | null;
  status: string;
  awareAt: string;
  deadlineAt: string;
  risk: string | null;
  subjectsEstimate: number | null;
  authorityNotifiedAt: string | null;
  subjectsNotifiedAt: string | null;
  hoursLeft: number | null;
  overdue: boolean;
}
interface Scope {
  responses: number;
  identifiedResponses: number;
  contacts: number;
  dataClasses: string[];
  surveys: { surveyId: string; title: string; responses: number; personalQuestions: string[] }[];
  accessInWindow: { events: number; exports: number; agentReads: number };
}

const STATUSES = ["open", "assessing", "notified", "not_reportable", "closed"];

export function Breaches() {
  const list = useLoad(() => tool<Breach[]>("list_breaches"), [], []);
  const act = useAction(list.reload);
  const [form, setForm] = useState({ title: "", description: "", awareAt: new Date().toISOString().slice(0, 16), risk: "risk" });
  const [scope, setScope] = useState<{ id: string; s: Scope } | null>(null);
  const add = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      await tool("log_breach", { title: form.title, ...(form.description ? { description: form.description } : {}), awareAt: new Date(form.awareAt).toISOString(), risk: form.risk });
      setForm({ ...form, title: "", description: "" });
    }, "Breach recorded: the authority must hear within 72 hours of when you became aware, unless it is unlikely to harm anyone");
  };
  return (
    <div>
      <h1>Breach register</h1>
      <p className="muted">Record every personal data breach, also ones you don't have to report (Art. 33(5)). Notify the supervisory authority within 72 hours of becoming aware unless the breach is unlikely to result in a risk, and tell the people affected without delay when the risk is high.</p>
      <Messages error={list.error || act.error} notice={act.notice} />
      <form className="card inline-form" onSubmit={add} aria-label="Record a breach">
        <h2>Record a breach</h2>
        <input required minLength={3} placeholder="What happened (short)" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} aria-label="Breach title" />
        <input placeholder="Details" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} aria-label="Breach details" />
        <label className="small">
          Aware since <input type="datetime-local" value={form.awareAt} onChange={(e) => setForm({ ...form, awareAt: e.target.value })} aria-label="Aware since" />
        </label>
        <select value={form.risk} onChange={(e) => setForm({ ...form, risk: e.target.value })} aria-label="Risk">
          <option value="unlikely">unlikely to harm</option>
          <option value="risk">risk</option>
          <option value="high">high risk</option>
        </select>
        <button className="primary" disabled={act.busy}>
          Record
        </button>
      </form>
      <table className="table scroll-sm" aria-label="Breaches">
        <thead>
          <tr>
            <th>Breach</th>
            <th>Aware</th>
            <th>Authority deadline</th>
            <th>Risk</th>
            <th>Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list.data.map((b) => (
            <tr key={b.id}>
              <td>
                {b.title}
                {b.description && <div className="muted small">{b.description}</div>}
              </td>
              <td>{fmtDate(b.awareAt)}</td>
              <td>
                {b.authorityNotifiedAt ? (
                  <span className="pill pill-open">notified {fmtDate(b.authorityNotifiedAt)}</span>
                ) : b.hoursLeft !== null ? (
                  <span className={`pill ${b.overdue ? "pill-closed" : "pill-draft"}`}>{b.overdue ? `${Math.abs(Math.round(b.hoursLeft))} h overdue` : `${Math.round(b.hoursLeft)} h left`}</span>
                ) : (
                  <span className="muted">–</span>
                )}
              </td>
              <td>{b.risk ?? "–"}</td>
              <td>
                <select aria-label={`Status of ${b.title}`} value={b.status} onChange={(e) => void act.run(() => tool("update_breach", { breachId: b.id, status: e.target.value }), "Status changed")}>
                  {STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s.replace(/_/g, " ")}
                    </option>
                  ))}
                </select>
              </td>
              <td className="actions">
                {!b.authorityNotifiedAt && (
                  <button className="ghost" onClick={() => void act.run(() => tool("update_breach", { breachId: b.id, authorityNotifiedAt: new Date().toISOString(), status: "notified" }), "Marked as notified")}>
                    Authority notified
                  </button>
                )}
                <button className="ghost" onClick={() => void act.run(async () => setScope({ id: b.id, s: await tool<Scope>("breach_scope", { since: new Date(Date.parse(b.awareAt) - 30 * 86_400_000).toISOString() }) }))}>
                  Scope
                </button>
                <a className="button ghost" href={`/api/privacy/breaches/${b.id}/notice?kind=authority`}>
                  <Download size={14} aria-hidden="true" /> Authority letter
                </a>
                <a className="button ghost" href={`/api/privacy/breaches/${b.id}/notice?kind=individuals`}>
                  <Download size={14} aria-hidden="true" /> Letter to people
                </a>
              </td>
            </tr>
          ))}
          {!list.data.length && (
            <tr>
              <td colSpan={6} className="muted">
                No breaches recorded.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {scope && (
        <section className="card" aria-label="Breach scope">
          <h2>Scope (30 days before awareness until now)</h2>
          <p>
            Up to <strong>{scope.s.responses}</strong> responses ({scope.s.identifiedResponses} linked to contacts), <strong>{scope.s.contacts}</strong> contacts; data classes: {scope.s.dataClasses.join(", ") || "none marked"}. Access in the window: {scope.s.accessInWindow.events} events, {scope.s.accessInWindow.exports} exports, {scope.s.accessInWindow.agentReads} agent reads.
          </p>
          <ul className="small">
            {scope.s.surveys.map((s) => (
              <li key={s.surveyId}>
                {s.title}: {s.responses} responses{s.personalQuestions.length ? `; personal questions ${s.personalQuestions.join(", ")}` : ""}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
