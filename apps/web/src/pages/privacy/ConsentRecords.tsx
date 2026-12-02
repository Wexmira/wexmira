/** Consent records: every decision with the notice version and the SHA-256 of the exact notice text. */
import { useState } from "react";
import { tool } from "../../api";
import { Messages, useLoad } from "../../components/email/shared";
import { fmtDate } from "../../util";

interface Rec {
  id: string;
  surveyId: string | null;
  surveyVersion: number | null;
  responseId: string | null;
  itemId: string;
  purposeId: string | null;
  granted: boolean;
  policyVersion: string | null;
  noticeSha256: string | null;
  language: string | null;
  source: string;
  createdAt: string;
  withdrawnAt: string | null;
  withdrawalChannel: string | null;
}

export function ConsentRecords() {
  const [f, setF] = useState({ surveyId: "", email: "" });
  const list = useLoad(() => tool<{ total: number; records: Rec[] }>("list_consent_records", { ...(f.surveyId ? { surveyId: f.surveyId } : {}), ...(f.email.includes("@") ? { email: f.email } : {}), limit: 200 }), [f.surveyId, f.email], { total: 0, records: [] });
  const surveys = useLoad(() => tool<{ id: string; title: string }[]>("list_surveys", { includeArchived: true }), [], []);
  return (
    <div>
      <h1>Consent records</h1>
      <p className="muted">Append-only proof of each consent decision: which survey version, which checkbox, the notice version and a SHA-256 of the exact notice text shown, the language, how it was given and, if withdrawn, when and how.</p>
      <Messages error={list.error} />
      <div className="filters">
        <select value={f.surveyId} onChange={(e) => setF({ ...f, surveyId: e.target.value })} aria-label="Survey">
          <option value="">all surveys</option>
          {surveys.data.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
        <input type="search" placeholder="A person's email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} aria-label="Person's email" />
        <span className="muted small">{list.data.total} records</span>
      </div>
      <table className="table compact scroll-sm" aria-label="Consent records">
        <thead>
          <tr>
            <th>When</th>
            <th>Survey</th>
            <th>Checkbox</th>
            <th>Decision</th>
            <th>Notice</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody>
          {list.data.records.map((r) => (
            <tr key={r.id}>
              <td>{fmtDate(r.createdAt)}</td>
              <td>
                {r.surveyId ?? "–"}
                {r.surveyVersion ? ` v${r.surveyVersion}` : ""}
              </td>
              <td>
                {r.itemId}
                {r.purposeId && <span className="muted small"> ({r.purposeId})</span>}
              </td>
              <td>{r.granted ? r.withdrawnAt ? <span className="pill pill-closed">withdrawn {fmtDate(r.withdrawnAt)}</span> : <span className="pill pill-open">given</span> : <span className="pill">not given</span>}</td>
              <td className="small">
                {r.policyVersion ?? "–"} <code title={r.noticeSha256 ?? ""}>{r.noticeSha256?.slice(0, 10)}</code> {r.language}
              </td>
              <td className="small">
                {r.source}
                {r.withdrawalChannel ? ` / ${r.withdrawalChannel}` : ""}
                {!r.responseId && r.surveyId ? <span className="muted"> (unlinked)</span> : null}
              </td>
            </tr>
          ))}
          {!list.data.records.length && (
            <tr>
              <td colSpan={6} className="muted">
                No consent records yet. Add consent checkboxes on a survey's Privacy tab.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
