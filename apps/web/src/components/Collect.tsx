/**
 * Collect tab: whether the survey takes responses, the share link (with
 * hidden fields and language), embed code, collection rules, personal links
 * for SMS/chat and the survey's email campaigns. All through MCP tools.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { errorText, tool } from "../api";
import { useSurvey } from "../pages/SurveyDetail";
import { fmtDate } from "../util";
import { Messages, QueueCounts, useLoad, type Campaign, type ContactList } from "./email/shared";

interface Collection {
  status: string;
  accepting: boolean;
  reason: string | null;
  completes: number;
  closeAt: string | null;
  responseLimit: number | null;
  identification: "anonymous" | "optional" | "required";
  oneResponsePerPerson: boolean;
  savePartial: boolean;
}

interface Share {
  link: string;
  linkWithParams?: string;
  embedHtml: string;
  hiddenFields: string[];
  collection: Collection;
}

interface PersonalLink {
  token: string;
  email: string | null;
  name: string | null;
  link: string;
  respondedAt: string | null;
}

const toLocal = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : "");

export function Collect() {
  const { detail, canEdit, reload: reloadSurvey } = useSurvey();
  const id = detail.id;
  const survey = detail.survey;
  const [hidden, setHidden] = useState<Record<string, string>>({});
  const [lang, setLang] = useState("");
  const params = { surveyId: id, ...(Object.values(hidden).some(Boolean) ? { hidden: Object.fromEntries(Object.entries(hidden).filter(([, v]) => v)) } : {}), ...(lang ? { language: lang } : {}) };
  const share = useLoad(() => tool<Share>("get_share_links", params), [id, JSON.stringify(params), detail.revision, detail.status], null as Share | null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const c = share.data?.collection;
  const langs = survey.languages ?? [];

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`${what} copied.`);
    } catch {
      setNotice(`Copy failed; select the ${what.toLowerCase()} and copy it by hand.`);
    }
  };

  return (
    <div>
      <Messages error={error || share.error} notice={notice} />
      {c && (
        <div className={`card collect-status ${c.accepting ? "is-open" : "is-closed"}`} role="status">
          <b>{c.accepting ? "Taking responses" : "Not taking responses"}</b>
          <span className="muted">
            {c.accepting
              ? `${c.completes} complete${c.responseLimit ? ` of ${c.responseLimit}` : ""}${c.closeAt ? `, closes ${fmtDate(c.closeAt)}` : ""}`
              : `because ${c.reason}.${detail.publishedVersion === null ? " Publish the survey first." : detail.status !== "open" ? " Use Open above." : ""}`}
          </span>
        </div>
      )}

      <div className="grid-2">
        <section className="card stack" aria-label="Share link">
          <h3>Share link</h3>
          {share.data && (
            <>
              <div className="row">
                <input readOnly value={share.data.linkWithParams ?? share.data.link} aria-label="Survey link" className="mono grow" onFocus={(e) => e.target.select()} />
                <button onClick={() => copy(share.data!.linkWithParams ?? share.data!.link, "Link")}>Copy</button>
                <a className="button" href={share.data.linkWithParams ?? share.data.link} target="_blank" rel="noreferrer">
                  Open
                </a>
              </div>
              {(share.data.hiddenFields.length > 0 || langs.length > 1) && (
                <details>
                  <summary className="small">Add hidden-field values or a language to the link</summary>
                  <div className="grid-2">
                    {share.data.hiddenFields.map((h) => (
                      <label key={h} className="small">
                        {h}
                        <input value={hidden[h] ?? ""} onChange={(e) => setHidden({ ...hidden, [h]: e.target.value })} aria-label={`Hidden field ${h}`} placeholder="e.g. facebook" />
                      </label>
                    ))}
                    {langs.length > 1 && (
                      <label className="small">
                        Language
                        <select value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Link language">
                          <option value="">respondent's own</option>
                          {langs.map((l) => (
                            <option key={l}>{l}</option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                </details>
              )}
              <label className="small">
                Embed on a web page
                <textarea readOnly rows={3} className="mono" value={share.data.embedHtml} aria-label="Embed code" onFocus={(e) => e.target.select()} />
              </label>
              <div>
                <button className="small" onClick={() => copy(share.data!.embedHtml, "Embed code")}>
                  Copy embed code
                </button>
              </div>
            </>
          )}
        </section>
        {c && <Rules key={JSON.stringify(c)} id={id} c={c} canEdit={canEdit} onSaved={async (msg) => (setNotice(msg), await share.reload(), await reloadSurvey())} onError={setError} />}
      </div>

      <PersonalLinks id={id} canEdit={canEdit} onNotice={setNotice} />
      <SurveyCampaigns id={id} canEdit={canEdit} />
    </div>
  );
}

function Rules({ id, c, canEdit, onSaved, onError }: { id: string; c: Collection; canEdit: boolean; onSaved: (msg: string) => Promise<unknown>; onError: (e: string) => void }) {
  const [f, setF] = useState({ closeAt: toLocal(c.closeAt), responseLimit: c.responseLimit ? String(c.responseLimit) : "", identification: c.identification, oneResponsePerPerson: c.oneResponsePerPerson, savePartial: c.savePartial });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    onError("");
    try {
      await tool("set_collection_settings", {
        surveyId: id,
        closeAt: f.closeAt ? new Date(f.closeAt).toISOString() : null,
        responseLimit: f.responseLimit ? Number(f.responseLimit) : null,
        identification: f.identification,
        oneResponsePerPerson: f.oneResponsePerPerson,
        savePartial: f.savePartial,
      });
      await onSaved("Collection settings saved. They apply at once.");
    } catch (e) {
      onError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack" aria-label="Collection settings">
      <h3>Collection settings</h3>
      <div className="grid-2">
        <label className="small">
          Close at
          <input type="datetime-local" disabled={!canEdit} value={f.closeAt} onChange={(e) => setF({ ...f, closeAt: e.target.value })} aria-label="Close at" />
        </label>
        <label className="small">
          Stop after this many complete responses
          <input type="number" min={1} disabled={!canEdit} value={f.responseLimit} onChange={(e) => setF({ ...f, responseLimit: e.target.value })} placeholder="no limit" aria-label="Response limit" />
        </label>
      </div>
      <label className="small">
        Who may answer
        <select disabled={!canEdit} value={f.identification} onChange={(e) => setF({ ...f, identification: e.target.value as Collection["identification"] })} aria-label="Identification">
          <option value="anonymous">Anyone with the link; responses stay anonymous</option>
          <option value="optional">Anyone; invitation links record who answered</option>
          <option value="required">Only personal invitation links (email or personal link)</option>
        </select>
      </label>
      <label className="check small">
        <input type="checkbox" disabled={!canEdit} checked={f.oneResponsePerPerson} onChange={(e) => setF({ ...f, oneResponsePerPerson: e.target.checked })} /> One response per invitation link (and per device)
      </label>
      <label className="check small">
        <input type="checkbox" disabled={!canEdit} checked={f.savePartial} onChange={(e) => setF({ ...f, savePartial: e.target.checked })} /> Save unfinished answers page by page
      </label>
      {canEdit && (
        <div>
          <button className="primary" disabled={busy} onClick={save}>
            Save settings
          </button>
        </div>
      )}
    </section>
  );
}

function PersonalLinks({ id, canEdit, onNotice }: { id: string; canEdit: boolean; onNotice: (m: string) => void }) {
  const lists = useLoad(() => tool<ContactList[]>("list_contact_lists"), [], []);
  const links = useLoad(() => tool<{ total: number; responded: number; links: PersonalLink[] }>("list_personal_links", { surveyId: id }), [], { total: 0, responded: 0, links: [] });
  const [listId, setListId] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!listId && lists.data[0]) setListId(lists.data[0].id);
  }, [lists.data]);

  const create = async () => {
    setErr("");
    try {
      const r = await tool<{ created: number; existing: number }>("create_personal_links", { surveyId: id, listId });
      await links.reload();
      onNotice(`${r.created} personal links created${r.existing ? ` (${r.existing} already had one)` : ""}.`);
    } catch (e) {
      setErr(errorText(e));
    }
  };
  const download = () => {
    const q = (v: string | null) => `"${(v ?? "").replace(/"/g, '""')}"`;
    const csv = "﻿email,name,link,responded_at\r\n" + links.data.links.map((l) => [q(l.email), q(l.name), q(l.link), q(l.respondedAt)].join(",")).join("\r\n") + "\r\n";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `${id}-personal-links.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <section className="card" aria-label="Personal links">
      <div className="card-head">
        <h3 className="grow">Personal links</h3>
        <span className="muted small">
          {links.data.total} links, {links.data.responded} answered
        </span>
      </div>
      <p className="muted small">One link per contact, to send by SMS, WhatsApp or print. Each link fills the contact's hidden fields and is marked when used.</p>
      {canEdit && (
        <div className="row wrap">
          <select value={listId} onChange={(e) => setListId(e.target.value)} aria-label="List for personal links">
            {!lists.data.length && <option value="">No contact lists yet</option>}
            {lists.data.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} ({l.members})
              </option>
            ))}
          </select>
          <button disabled={!listId} onClick={create}>
            Create links for this list
          </button>
          {links.data.total > 0 && <button onClick={download}>Download CSV</button>}
          {!lists.data.length && <Link to="/email/contacts">Import contacts</Link>}
        </div>
      )}
      {err && <p className="error">{err}</p>}
      {links.data.total > 0 && (
        <table className="table compact scroll-sm" aria-label="Personal links table">
          <thead>
            <tr>
              <th>Contact</th>
              <th>Link</th>
              <th>Answered</th>
            </tr>
          </thead>
          <tbody>
            {links.data.links.slice(0, 50).map((l) => (
              <tr key={l.token}>
                <td>{l.name ? `${l.name} <${l.email}>` : l.email}</td>
                <td className="mono small cell" title={l.link}>
                  {l.link}
                </td>
                <td>{l.respondedAt ? fmtDate(l.respondedAt) : <span className="muted">–</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {links.data.total > 50 && <p className="muted small">Showing 50 of {links.data.total}; download the CSV for all.</p>}
    </section>
  );
}

function SurveyCampaigns({ id, canEdit }: { id: string; canEdit: boolean }) {
  const camps = useLoad(() => tool<Campaign[]>("list_campaigns", { surveyId: id }), [], []);
  return (
    <section className="card" aria-label="Email campaigns">
      <div className="card-head">
        <h3 className="grow">Email invitations</h3>
        {canEdit && (
          <Link className="button" to={`/email/campaigns?survey=${encodeURIComponent(id)}&new=1`}>
            New campaign
          </Link>
        )}
      </div>
      {camps.data.length ? (
        <table className="table compact" aria-label="Survey campaigns">
          <tbody>
            {camps.data.map((x) => (
              <tr key={x.id}>
                <td>
                  <Link to={`/email/campaigns/${x.id}`}>{x.subject}</Link>
                </td>
                <td>
                  <span className={`pill pill-c-${x.status}`}>{x.status}</span>
                </td>
                <td>
                  <QueueCounts stats={x.stats} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted small">No email campaigns for this survey yet.</p>
      )}
    </section>
  );
}
