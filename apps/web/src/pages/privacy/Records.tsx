/** The Art. 30 record of processing (generated), DPIA drafts per survey, the audit chain check and the document templates. */
import { useState } from "react";
import { Link } from "react-router";
import { Download, ShieldCheck } from "lucide-react";
import { tool } from "../../api";
import { Messages, useAction, useLoad } from "../../components/email/shared";

interface Ropa {
  generatedAt: string;
  controller: { name: string };
  entries: { surveyId: string; activity: string; purposes: string[]; dataCategories: string[]; specialCategories: string[]; retention: string; problems: string[] }[];
  toms: string[];
}
interface Verify {
  ok: boolean;
  checked: number;
  unchained: number;
  altered: number[];
  brokenLinks: number[];
}

export function Records() {
  const ropa = useLoad(() => tool<Ropa>("generate_ropa"), [], null);
  const surveys = useLoad(() => tool<{ id: string; title: string }[]>("list_surveys", { includeArchived: true }), [], []);
  const [dpia, setDpia] = useState("");
  const [verify, setVerify] = useState<Verify | null>(null);
  const act = useAction(async () => {});
  return (
    <div>
      <h1>Records and DPIA</h1>
      <p className="muted">Drafts generated from your surveys' privacy settings, data classes, data flows and retention rules. Check and complete them; they are not legal advice. Templates for a data processing agreement, privacy policy and runbooks are in docs/compliance/.</p>
      <Messages error={ropa.error || act.error} notice={act.notice} />
      <section className="card" aria-label="Record of processing">
        <div className="card-head">
          <h2>Record of processing activities (Art. 30)</h2>
          <span className="spacer" />
          <a className="button ghost" href="/api/privacy/ropa?format=md">
            <Download size={15} aria-hidden="true" /> Markdown
          </a>
          <a className="button ghost" href="/api/privacy/ropa?format=csv">
            CSV
          </a>
        </div>
        {ropa.data && (
          <>
            <p className="small muted">
              Controller: {ropa.data.controller.name} · {ropa.data.entries.length} processing activities (surveys that collect personal data)
            </p>
            <table className="table compact scroll-sm">
              <thead>
                <tr>
                  <th>Activity</th>
                  <th>Purposes</th>
                  <th>Data</th>
                  <th>Retention</th>
                </tr>
              </thead>
              <tbody>
                {ropa.data.entries.map((e) => (
                  <tr key={e.surveyId}>
                    <td>
                      <Link to={`/surveys/${encodeURIComponent(e.surveyId)}/privacy`}>{e.activity}</Link>
                      {e.problems.length > 0 && <div className="error-text small">{e.problems.length} problem(s)</div>}
                    </td>
                    <td className="small">{e.purposes.join("; ") || <span className="muted">not set</span>}</td>
                    <td className="small">
                      {e.dataCategories.join("; ")}
                      {e.specialCategories.length > 0 && <span className="pill pill-closed">special</span>}
                    </td>
                    <td className="small">{e.retention}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>
      <section className="card" aria-label="DPIA">
        <h2>DPIA draft</h2>
        <div className="row">
          <select value={dpia} onChange={(e) => setDpia(e.target.value)} aria-label="Survey for the DPIA">
            <option value="">Choose a survey</option>
            {surveys.data.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
          {dpia && (
            <a className="button ghost" href={`/api/privacy/dpia/${encodeURIComponent(dpia)}`}>
              <Download size={15} aria-hidden="true" /> DPIA draft (Markdown)
            </a>
          )}
        </div>
      </section>
      <section className="card" aria-label="Audit log integrity">
        <div className="card-head">
          <h2>Audit log integrity</h2>
          <span className="spacer" />
          <button onClick={() => void act.run(async () => setVerify(await tool<Verify>("verify_audit_log")))}>
            <ShieldCheck size={15} aria-hidden="true" /> Verify hash chain
          </button>
        </div>
        <p className="small muted">Every audit entry carries a hash of the previous one, so edited or deleted entries show up here. Reads of personal data (including by AI agents over MCP) are logged too.</p>
        {verify && (
          <p className={verify.ok ? "success" : "error"} role="status">
            {verify.ok ? `Intact: ${verify.checked} entries verified` : `Problems: ${verify.altered.length} changed entries, ${verify.brokenLinks.length} broken links`}
            {verify.unchained ? ` (${verify.unchained} older entries from before the chain)` : ""}.
          </p>
        )}
      </section>
      {ropa.data && (
        <section className="card" aria-label="Measures">
          <h2>Technical and organisational measures in Wexmira</h2>
          <ul className="small">
            {ropa.data.toms.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
