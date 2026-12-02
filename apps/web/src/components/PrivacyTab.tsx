/**
 * Privacy tab of a survey (GDPR): the privacy check, the notice with controllers and purposes, consent
 * checkboxes, what is collected (identification, IP, user agent, timestamps, device storage, receipt link),
 * data classes per question with keyword suggestions, the retention rule, audience and the Art. 9 condition,
 * and the DPIA screening. Every change goes through the same MCP tools agents use.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { AlertTriangle, CheckCircle2, Download, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { DATA_CLASSES, LAWFUL_BASES, type ConsentItem, type DataClass, type LawfulBasis } from "@wexmira/schema";
import { tool } from "../api";
import { useCanPrivacy } from "../auth";
import { useSurvey } from "../pages/SurveyDetail";
import { lt, setLt } from "../util";
import { Messages, useAction, useLoad } from "./email/shared";

interface Issue {
  path: string;
  message: string;
}
interface Check {
  ok: boolean;
  errors: Issue[];
  warnings: Issue[];
  personalData: string[];
}
interface InvItem {
  questionId: string;
  parent?: string;
  title: string;
  type: string;
  dataClass: DataClass;
  explicit: boolean;
  detected: string[];
  suggested: DataClass | null;
}
interface Dpia {
  screening: { criteria: { id: string; label: string; met: boolean | null; why: string }[]; met: number; likelyNeeded: boolean };
}

const BASIS_LABEL: Record<LawfulBasis, string> = {
  consent: "Consent",
  contract: "Contract",
  legal_obligation: "Legal obligation",
  vital_interests: "Vital interests",
  public_task: "Public task",
  legitimate_interests: "Legitimate interests",
};
const ART9 = { a: "a: explicit consent", b: "b: employment law", c: "c: vital interests", d: "d: not-for-profit body", e: "e: made public by the person", f: "f: legal claims", g: "g: substantial public interest", h: "h: health or social care", i: "i: public health", j: "j: research or statistics" } as const;

export function PrivacyTab() {
  const { detail, lang, canEdit, edit, reload } = useSurvey();
  const officer = useCanPrivacy();
  const s = detail.survey;
  const p = s.privacy ?? {};
  const def = s.defaultLanguage ?? "en";
  const key = `${detail.id}:${detail.revision}`;
  const check = useLoad(() => tool<Check>("privacy_check", { surveyId: detail.id }), [key], null);
  const inv = useLoad(() => tool<{ items: InvItem[] }>("data_inventory", { surveyId: detail.id }), [key], { items: [] });
  const dpia = useLoad(() => tool<Dpia>("generate_dpia_draft", { surveyId: detail.id }), [key], null);
  const act = useAction(async () => {
    await check.reload();
  });
  const save = (name: string, args: Record<string, unknown>, done: string) => act.run(async () => {
    if (!(await edit(name, args))) throw new Error("Not saved");
  }, done);

  // ----- notice form state
  const [n, setN] = useState(() => noticeState());
  function noticeState() {
    return {
      policyVersion: p.notice?.policyVersion ?? new Date().toISOString().slice(0, 7),
      short: lt(p.notice?.short ?? "", lang),
      full: lt(p.notice?.full ?? "", lang),
      policyUrl: p.notice?.policyUrl ?? "",
      controller: p.controllers?.[0]?.name ?? "",
      contact: p.controllers?.[0]?.contact ?? "",
      dpo: p.controllers?.[0]?.dpoContact ?? "",
      purposes: (p.purposes ?? []).map((x) => ({ id: x.id, text: lt(x.text, lang), lawfulBasis: x.lawfulBasis, legitimateInterest: x.legitimateInterest ?? "" })),
      recipients: (p.recipients ?? []).join("; "),
      retentionText: lt(p.retentionText ?? "", lang),
      authority: p.authority?.name ?? "",
    };
  }
  const [items, setItems] = useState<ConsentItem[]>(p.consent?.items ?? []);
  useEffect(() => {
    setN(noticeState());
    setItems(p.consent?.items ?? []);
  }, [detail.revision, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveNotice = () =>
    save(
      "set_privacy_notice",
      {
        policyVersion: n.policyVersion.trim(),
        short: setLt(p.notice?.short ?? "", lang, n.short, def),
        ...(n.full.trim() ? { full: setLt(p.notice?.full ?? "", lang, n.full, def) } : {}),
        ...(n.policyUrl.trim() ? { policyUrl: n.policyUrl.trim() } : {}),
        ...(n.controller.trim() ? { controllers: [{ name: n.controller.trim(), ...(n.contact.trim() ? { contact: n.contact.trim() } : {}), ...(n.dpo.trim() ? { dpoContact: n.dpo.trim() } : {}) }] } : {}),
        purposes: n.purposes.filter((x) => x.id && x.text).map((x, i) => ({ id: x.id, text: setLt(p.purposes?.[i]?.text ?? "", lang, x.text, def), lawfulBasis: x.lawfulBasis, ...(x.legitimateInterest ? { legitimateInterest: x.legitimateInterest } : {}) })),
        ...(n.recipients.trim() ? { recipients: n.recipients.split(";").map((x) => x.trim()).filter(Boolean) } : {}),
        ...(n.retentionText.trim() ? { retentionText: setLt(p.retentionText ?? "", lang, n.retentionText, def) } : {}),
        ...(n.authority.trim() ? { authority: { name: n.authority.trim() } } : {}),
      },
      "Privacy notice saved",
    );

  const c = p.collection ?? {};
  const r = p.retention ?? {};
  const a = p.audience ?? {};
  const identification = s.settings?.identification ?? "anonymous";
  const errors = check.data?.errors ?? [];
  const warnings = check.data?.warnings ?? [];

  return (
    <div className="privacy-tab">
      <div className="page-head">
        <h2>
          <ShieldCheck size={20} aria-hidden="true" style={{ verticalAlign: "-3px", marginRight: 6 }} />
          Privacy
        </h2>
        <span className={`pill ${check.data?.personalData.length ? "pill-draft" : "pill-open"}`}>{check.data?.personalData.length ? "collects personal data" : "no personal data detected"}</span>
        <span className="pill">{identification}</span>
        <span className="spacer" />
        <a className="button ghost" href={`/p/notice/${encodeURIComponent(detail.id)}?lang=${lang}`} target="_blank" rel="noreferrer">
          Notice page
        </a>
      </div>
      <p className="muted small">These settings help you meet GDPR duties; they don't make a survey compliant on their own. See docs/GDPR.md.</p>
      <Messages error={act.error || check.error} notice={act.notice} />

      <section className="card" aria-label="Privacy check">
        <h3>Privacy check</h3>
        {check.data && !errors.length && !warnings.length && (
          <p className="ok-line">
            <CheckCircle2 size={16} aria-hidden="true" /> Nothing to fix.
          </p>
        )}
        {check.data?.personalData.length ? <p className="small muted">Personal data because: {check.data.personalData.join("; ")}.</p> : null}
        <ul className="issues" aria-label="Privacy problems">
          {errors.map((e, i) => (
            <li key={`e${i}`} className="issue issue-error">
              <AlertTriangle size={15} aria-hidden="true" /> <span>{e.message}</span>
            </li>
          ))}
          {warnings.map((w, i) => (
            <li key={`w${i}`} className="issue issue-warn">
              <AlertTriangle size={15} aria-hidden="true" /> <span>{w.message}</span>
            </li>
          ))}
        </ul>
        {errors.length > 0 && <p className="small muted">Publishing is refused while errors remain (unless an admin set the privacy check to warn).</p>}
      </section>

      <section className="card" aria-label="Privacy notice">
        <h3>Privacy notice</h3>
        <p className="small muted">Shown on the welcome page (short) and behind the Privacy link on every page (full). Language: {lang}.</p>
        <div className="form-grid">
          <label className="field">
            <span className="field-label">Notice version</span>
            <input value={n.policyVersion} onChange={(e) => setN({ ...n, policyVersion: e.target.value })} disabled={!canEdit} />
          </label>
          <label className="field">
            <span className="field-label">Organisation (controller)</span>
            <input value={n.controller} onChange={(e) => setN({ ...n, controller: e.target.value })} disabled={!canEdit} placeholder="Instance default" />
          </label>
          <label className="field">
            <span className="field-label">Privacy contact</span>
            <input value={n.contact} onChange={(e) => setN({ ...n, contact: e.target.value })} disabled={!canEdit} />
          </label>
          <label className="field">
            <span className="field-label">Data protection officer</span>
            <input value={n.dpo} onChange={(e) => setN({ ...n, dpo: e.target.value })} disabled={!canEdit} />
          </label>
        </div>
        <label className="field">
          <span className="field-label">Short notice (welcome page)</span>
          <textarea rows={3} value={n.short} onChange={(e) => setN({ ...n, short: e.target.value })} disabled={!canEdit} placeholder="Who collects your answers, why, how long they are kept and your rights." />
        </label>
        <label className="field">
          <span className="field-label">Full notice (Privacy link)</span>
          <textarea rows={4} value={n.full} onChange={(e) => setN({ ...n, full: e.target.value })} disabled={!canEdit} />
        </label>
        <div className="form-grid">
          <label className="field">
            <span className="field-label">Recipients (separate with ;)</span>
            <input value={n.recipients} onChange={(e) => setN({ ...n, recipients: e.target.value })} disabled={!canEdit} />
          </label>
          <label className="field">
            <span className="field-label">How long answers are kept</span>
            <input value={n.retentionText} onChange={(e) => setN({ ...n, retentionText: e.target.value })} disabled={!canEdit} />
          </label>
          <label className="field">
            <span className="field-label">Supervisory authority</span>
            <input value={n.authority} onChange={(e) => setN({ ...n, authority: e.target.value })} disabled={!canEdit} placeholder="Instance default" />
          </label>
          <label className="field">
            <span className="field-label">Privacy policy URL</span>
            <input type="url" value={n.policyUrl} onChange={(e) => setN({ ...n, policyUrl: e.target.value })} disabled={!canEdit} placeholder="Instance default" />
          </label>
        </div>
        <h4>Purposes and lawful basis</h4>
        {n.purposes.map((x, i) => (
          <div className="purpose-row" key={i}>
            <input aria-label={`Purpose ${i + 1} id`} value={x.id} onChange={(e) => setN({ ...n, purposes: n.purposes.map((y, j) => (j === i ? { ...y, id: e.target.value.replace(/[^A-Za-z0-9_-]/g, "") } : y)) })} placeholder="id" disabled={!canEdit} />
            <input aria-label={`Purpose ${i + 1}`} value={x.text} onChange={(e) => setN({ ...n, purposes: n.purposes.map((y, j) => (j === i ? { ...y, text: e.target.value } : y)) })} placeholder="What the answers are used for" disabled={!canEdit} />
            <select aria-label={`Lawful basis of purpose ${i + 1}`} value={x.lawfulBasis} onChange={(e) => setN({ ...n, purposes: n.purposes.map((y, j) => (j === i ? { ...y, lawfulBasis: e.target.value as LawfulBasis } : y)) })} disabled={!canEdit}>
              {LAWFUL_BASES.map((b) => (
                <option key={b} value={b}>
                  {BASIS_LABEL[b]}
                </option>
              ))}
            </select>
            {x.lawfulBasis === "legitimate_interests" && (
              <input aria-label={`Legitimate interest of purpose ${i + 1}`} value={x.legitimateInterest} onChange={(e) => setN({ ...n, purposes: n.purposes.map((y, j) => (j === i ? { ...y, legitimateInterest: e.target.value } : y)) })} placeholder="The interest and your balancing test" disabled={!canEdit} />
            )}
            {canEdit && (
              <button className="icon-btn" aria-label={`Remove purpose ${i + 1}`} onClick={() => setN({ ...n, purposes: n.purposes.filter((_, j) => j !== i) })}>
                <Trash2 size={15} />
              </button>
            )}
          </div>
        ))}
        {canEdit && (
          <div className="row">
            <button className="ghost" onClick={() => setN({ ...n, purposes: [...n.purposes, { id: `purpose${n.purposes.length + 1}`, text: "", lawfulBasis: "legitimate_interests", legitimateInterest: "" }] })}>
              <Plus size={15} aria-hidden="true" /> Add purpose
            </button>
            <span className="spacer" />
            <button className="primary" disabled={act.busy || !n.short.trim() || !n.policyVersion.trim()} onClick={() => void saveNotice()}>
              Save notice
            </button>
          </div>
        )}
      </section>

      <section className="card" aria-label="Consent checkboxes">
        <h3>Consent checkboxes</h3>
        <p className="small muted">One box per purpose, never pre-ticked. Required boxes must be ticked to start. Each decision is stored with the notice version and a hash of the notice text.</p>
        {items.map((it, i) => (
          <div className="purpose-row" key={i}>
            <input aria-label={`Consent ${i + 1} id`} value={it.id} onChange={(e) => setItems(items.map((y, j) => (j === i ? { ...y, id: e.target.value.replace(/[^A-Za-z0-9_-]/g, "") } : y)))} disabled={!canEdit} />
            <input aria-label={`Consent ${i + 1} text`} value={lt(it.label, lang)} onChange={(e) => setItems(items.map((y, j) => (j === i ? { ...y, label: setLt(y.label, lang, e.target.value, def) } : y)))} placeholder="I agree that..." disabled={!canEdit} />
            <select aria-label={`Consent ${i + 1} purpose`} value={it.purposeId ?? ""} onChange={(e) => setItems(items.map((y, j) => (j === i ? { ...y, purposeId: e.target.value || undefined } : y)))} disabled={!canEdit}>
              <option value="">no purpose</option>
              {(p.purposes ?? []).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.id}
                </option>
              ))}
            </select>
            <label className="small check">
              <input type="checkbox" checked={!!it.required} onChange={(e) => setItems(items.map((y, j) => (j === i ? { ...y, required: e.target.checked } : y)))} disabled={!canEdit} /> required
            </label>
            {canEdit && (
              <button className="icon-btn" aria-label={`Remove consent ${i + 1}`} onClick={() => setItems(items.filter((_, j) => j !== i))}>
                <Trash2 size={15} />
              </button>
            )}
          </div>
        ))}
        {canEdit && (
          <div className="row">
            <button className="ghost" onClick={() => setItems([...items, { id: `consent${items.length + 1}`, label: "", required: false }])}>
              <Plus size={15} aria-hidden="true" /> Add checkbox
            </button>
            <span className="spacer" />
            <button className="primary" disabled={act.busy} onClick={() => void save("set_consent_items", { items: items.length ? items.map(({ defaultChecked: _d, ...x }) => x) : null }, "Consent checkboxes saved")}>
              Save checkboxes
            </button>
          </div>
        )}
      </section>

      <section className="card" aria-label="What is collected">
        <h3>What is collected</h3>
        <div className="form-grid">
          <label className="field">
            <span className="field-label">Identification</span>
            <select value={identification} onChange={(e) => void save("set_privacy_collection", { identification: e.target.value }, "Saved")} disabled={!canEdit} aria-label="Identification">
              <option value="anonymous">anonymous (no contact, IP or device data)</option>
              <option value="optional">optional (linked when invited)</option>
              <option value="required">required (personal links only)</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">IP address</span>
            <select value={c.ip ?? "off"} onChange={(e) => void save("set_privacy_collection", { ip: e.target.value }, "Saved")} disabled={!canEdit || identification === "anonymous"} aria-label="IP address">
              <option value="off">off</option>
              <option value="truncated">truncated (pseudonymous)</option>
              <option value="full">full</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">Timestamps</span>
            <select value={c.timestamps ?? "exact"} onChange={(e) => void save("set_privacy_collection", { timestamps: e.target.value }, "Saved")} disabled={!canEdit} aria-label="Timestamps">
              <option value="exact">exact</option>
              <option value="day">rounded to the day</option>
            </select>
          </label>
        </div>
        <div className="checks">
          <label className="check">
            <input type="checkbox" checked={!!c.userAgent} disabled={!canEdit || identification === "anonymous"} onChange={(e) => void save("set_privacy_collection", { userAgent: e.target.checked }, "Saved")} /> Store the browser's user agent
          </label>
          <label className="check">
            <input type="checkbox" checked={c.deviceStorage !== false} disabled={!canEdit} onChange={(e) => void save("set_privacy_collection", { deviceStorage: e.target.checked }, "Saved")} /> Keep unfinished answers on the respondent's device to resume (no cookies)
          </label>
          <label className="check">
            <input type="checkbox" checked={p.selfService !== false} disabled={!canEdit} onChange={(e) => void save("set_privacy_collection", { selfService: e.target.checked }, "Saved")} /> Privacy receipt link on the end page (view, download, withdraw, delete)
          </label>
        </div>
      </section>

      <section className="card" aria-label="Data classes">
        <h3>Personal-data inventory</h3>
        <p className="small muted">Mark what each question collects. Suggestions come from words in the question (English, Sinhala, Tamil).</p>
        <table className="table compact scroll-sm">
          <thead>
            <tr>
              <th>Question</th>
              <th>Type</th>
              <th>Data class</th>
              <th>Suggestion</th>
            </tr>
          </thead>
          <tbody>
            {inv.data.items.map((q) => (
              <tr key={q.questionId}>
                <td>
                  {q.title} <span className="muted small">{q.questionId}</span>
                </td>
                <td className="small">{q.type}</td>
                <td>
                  <select aria-label={`Data class of ${q.questionId}`} value={q.dataClass} disabled={!canEdit} onChange={(e) => void save("set_data_class", { questionId: q.questionId, dataClass: e.target.value }, `${q.questionId}: ${e.target.value}`)}>
                    {DATA_CLASSES.map((d) => (
                      <option key={d} value={d}>
                        {d}
                        {!q.explicit && d === q.dataClass ? " (by type)" : ""}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="small">{q.suggested ? <span className="pill pill-draft">{q.suggested}: {q.detected.join(", ")}</span> : <span className="muted">–</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div className="grid-2">
        <section className="card" aria-label="Retention">
          <h3>Retention</h3>
          <RetentionForm value={r} disabled={!canEdit} busy={act.busy} onSave={(v) => void save("set_retention_policy", v, "Retention rule saved")} />
        </section>
        <section className="card" aria-label="Audience and special data">
          <h3>Audience and special data</h3>
          <div className="checks">
            <label className="check">
              <input type="checkbox" checked={!!a.childrenLikely} disabled={!canEdit} onChange={(e) => void save("set_privacy_audience", { childrenLikely: e.target.checked }, "Saved")} /> Children may answer
            </label>
            <label className="check">
              <input type="checkbox" checked={!!a.employees} disabled={!canEdit} onChange={(e) => void save("set_privacy_audience", { employees: e.target.checked }, "Saved")} /> Respondents are employees
            </label>
            <label className="check">
              <input type="checkbox" checked={!!a.parentalConsent} disabled={!canEdit} onChange={(e) => void save("set_privacy_audience", { parentalConsent: e.target.checked }, "Saved")} /> A parent must confirm first
            </label>
          </div>
          <div className="row">
            <label className="field">
              <span className="field-label">Minimum age</span>
              <input type="number" min={1} max={120} defaultValue={a.minAge ?? ""} key={`age${detail.revision}`} id="min-age" disabled={!canEdit} aria-label="Minimum age" />
            </label>
            {canEdit && !s.pages.some((pg) => pg.id === "age_gate") && (
              <button className="ghost" onClick={() => void save("add_age_gate", { minAge: Number((document.getElementById("min-age") as HTMLInputElement).value) || 16 }, "Age gate added as the first page")}>
                Add age gate
              </button>
            )}
          </div>
          <label className="field">
            <span className="field-label">Art. 9 condition (special-category data)</span>
            <select
              value={p.specialCategoryCondition?.article9 ?? ""}
              disabled={!canEdit}
              aria-label="Art. 9 condition"
              onChange={(e) => void save("set_privacy_audience", { specialCategoryCondition: e.target.value ? { article9: e.target.value, text: p.specialCategoryCondition?.text ?? ART9[e.target.value as keyof typeof ART9] } : null }, "Saved")}
            >
              <option value="">none</option>
              {Object.entries(ART9).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        </section>
      </div>

      <section className="card" aria-label="DPIA screening">
        <div className="card-head">
          <h3>DPIA screening</h3>
          {dpia.data && <span className={`pill ${dpia.data.screening.likelyNeeded ? "pill-closed" : "pill-open"}`}>{dpia.data.screening.likelyNeeded ? "DPIA likely needed" : `${dpia.data.screening.met} criteria met`}</span>}
          <span className="spacer" />
          {officer && (
            <a className="button ghost" href={`/api/privacy/dpia/${encodeURIComponent(detail.id)}`}>
              <Download size={15} aria-hidden="true" /> DPIA draft (Markdown)
            </a>
          )}
        </div>
        <ul className="criteria">
          {dpia.data?.screening.criteria.map((x) => (
            <li key={x.id} className={x.met ? "met" : x.met === null ? "unknown" : ""}>
              <strong>{x.met ? "Yes" : x.met === null ? "Decide" : "No"}</strong> {x.label} <span className="muted small">{x.why}</span>
            </li>
          ))}
        </ul>
        {officer && (
          <p className="small">
            Requests, consent records and the record of processing: <Link to="/privacy">Privacy centre</Link>
          </p>
        )}
      </section>
      <button hidden onClick={() => void reload()} />
    </div>
  );
}

function RetentionForm({ value, disabled, busy, onSave }: { value: { responsesDays?: number; action?: "delete" | "anonymise"; partialsDays?: number; detachIdentityDays?: number; legalHold?: boolean }; disabled: boolean; busy: boolean; onSave: (v: Record<string, unknown>) => void }) {
  const from = () => ({ responsesDays: value.responsesDays ?? 0, action: value.action ?? "delete", partialsDays: value.partialsDays ?? 0, detachIdentityDays: value.detachIdentityDays ?? 0, legalHold: !!value.legalHold });
  const [v, setV] = useState(from);
  // Reset only when the saved rule changes (a survey without a rule passes a new {} on every render).
  const saved = JSON.stringify(value);
  useEffect(() => setV(from()), [saved]); // eslint-disable-line react-hooks/exhaustive-deps
  const num = (k: "responsesDays" | "partialsDays" | "detachIdentityDays", label: string) => (
    <label className="field">
      <span className="field-label">{label}</span>
      <input type="number" min={0} value={v[k]} onChange={(e) => setV({ ...v, [k]: Math.max(0, Number(e.target.value) || 0) })} disabled={disabled} aria-label={label} />
    </label>
  );
  return (
    <>
      <p className="small muted">0 = use the instance default (Privacy centre › Settings).</p>
      <div className="form-grid">
        {num("responsesDays", "Keep responses (days)")}
        <label className="field">
          <span className="field-label">Then</span>
          <select value={v.action} onChange={(e) => setV({ ...v, action: e.target.value as "delete" | "anonymise" })} disabled={disabled} aria-label="Retention action">
            <option value="delete">delete</option>
            <option value="anonymise">anonymise</option>
          </select>
        </label>
        {num("partialsDays", "Keep unfinished (days)")}
        {num("detachIdentityDays", "Unlink contacts after (days)")}
      </div>
      <label className="check">
        <input type="checkbox" checked={v.legalHold} onChange={(e) => setV({ ...v, legalHold: e.target.checked })} disabled={disabled} /> Legal hold (pause deletion)
      </label>
      {!disabled && (
        <div className="row">
          <span className="spacer" />
          <button
            className="primary"
            disabled={busy}
            onClick={() => onSave({ responsesDays: v.responsesDays || null, action: v.action, partialsDays: v.partialsDays || null, detachIdentityDays: v.detachIdentityDays || null, legalHold: v.legalHold })}
          >
            Save retention
          </button>
        </div>
      )}
    </>
  );
}
