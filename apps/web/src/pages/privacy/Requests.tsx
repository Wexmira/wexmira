/**
 * Privacy requests from people (GDPR Art. 12-22): record one with its date, see the one-month deadline, find
 * everything about the person, download a copy (JSON, CSV, HTML), and restrict, object, withdraw consent,
 * correct or erase, then close the request.
 */
import { useState, type FormEvent } from "react";
import { Download, Search } from "lucide-react";
import { tool } from "../../api";
import { Messages, useAction, useLoad } from "../../components/email/shared";
import { fmtDate } from "../../util";

export interface SubjectRequest {
  id: string;
  type: string;
  status: string;
  subjectEmail: string | null;
  subjectRefs: { responseId?: string; contactId?: string };
  receivedAt: string;
  dueAt: string;
  extendedUntil: string | null;
  extensionReason: string | null;
  verification: { method: string; by: string; at: string } | null;
  closedAt: string | null;
  refusalReason: string | null;
  notes: string | null;
  daysLeft: number | null;
  overdue: boolean;
}
interface SubjectData {
  found: boolean;
  subject: { emails: string[]; contactIds: string[] };
  locations: { place: string; count: number; note?: string }[];
  responses: { id: string; surveyId: string; surveyTitle: string; status: string; startedAt: string; completedAt: string | null; restrictedAt: string | null }[];
  recipients: { kind: string; detail: string; at: string | null }[];
  consents: { itemId: string; granted: boolean; withdrawnAt: string | null }[];
}

const TYPES = ["access", "portability", "rectification", "erasure", "restriction", "objection", "withdraw_consent", "complaint"];
const STATUSES = ["new", "verifying", "in_progress", "done", "refused"];

const refOf = (r: { subjectEmail: string | null; subjectRefs: { responseId?: string; contactId?: string } }) => ({
  ...(r.subjectEmail && !r.subjectEmail.includes("***") ? { email: r.subjectEmail } : {}),
  ...(r.subjectRefs.responseId ? { responseId: r.subjectRefs.responseId } : {}),
  ...(r.subjectRefs.contactId ? { contactId: r.subjectRefs.contactId } : {}),
});

export function Requests() {
  const [open, setOpen] = useState(true);
  const list = useLoad(() => tool<SubjectRequest[]>("list_subject_requests", open ? { open: true } : {}), [open], []);
  const act = useAction(list.reload);
  const [form, setForm] = useState({ type: "access", email: "", responseId: "", receivedAt: new Date().toISOString().slice(0, 10), notes: "", verification: "" });
  const [selected, setSelected] = useState<string | null>(null);
  // The open request stays on screen after it is closed (and drops out of the open list), with its fresh state.
  const [kept, setKept] = useState<SubjectRequest | null>(null);
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<SubjectData | null>(null);
  const sel = (kept?.id === selected ? kept : null) ?? list.data.find((r) => r.id === selected) ?? null;
  const reloadSelected = async () => {
    await list.reload();
    if (selected) setKept(await tool<SubjectRequest>("get_subject_request", { requestId: selected }));
  };

  const create = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const r = await tool<SubjectRequest>("create_subject_request", {
        type: form.type,
        ...(form.email.trim() ? { email: form.email.trim() } : {}),
        ...(form.responseId.trim() ? { responseId: form.responseId.trim() } : {}),
        receivedAt: new Date(`${form.receivedAt}T12:00:00`).toISOString(),
        ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
        ...(form.verification.trim() ? { verification: form.verification.trim() } : {}),
      });
      setSelected(r.id);
      setForm({ ...form, email: "", responseId: "", notes: "", verification: "" });
      return r;
    }, (r: SubjectRequest) => `Request recorded; due ${fmtDate(r.dueAt)}`);
  };

  const find = (e: FormEvent) => {
    e.preventDefault();
    const q = search.trim();
    if (!q) return;
    void act.run(async () => setFound(await tool<SubjectData>("find_subject_data", q.includes("@") ? { email: q } : { responseId: q })));
  };

  return (
    <div>
      <h1>Privacy requests</h1>
      <p className="muted">Requests from people about their data. Answer within one calendar month (extendable by two months for complex requests, telling the person within the first month). Complaints: acknowledge within 30 days.</p>
      <Messages error={list.error || act.error} notice={act.notice} />

      <form className="card search-person" onSubmit={find} aria-label="Find a person">
        <Search size={16} aria-hidden="true" />
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a person: email or response id" aria-label="Find a person" />
        <button className="primary" disabled={act.busy}>
          Find
        </button>
      </form>
      {found && <DataMap data={found} />}

      <form className="card inline-form request-form" onSubmit={create} aria-label="New privacy request">
        <h2>New request</h2>
        <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} aria-label="Request type">
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {t.replace(/_/g, " ")}
            </option>
          ))}
        </select>
        <input type="email" placeholder="Person's email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} aria-label="Person's email" />
        <input placeholder="or response id" value={form.responseId} onChange={(e) => setForm({ ...form, responseId: e.target.value })} aria-label="Response id" />
        <label className="small">
          Received <input type="date" value={form.receivedAt} onChange={(e) => setForm({ ...form, receivedAt: e.target.value })} aria-label="Received on" />
        </label>
        <input placeholder="How identity was checked" value={form.verification} onChange={(e) => setForm({ ...form, verification: e.target.value })} aria-label="Identity check" />
        <input placeholder="Notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} aria-label="Notes" />
        <button className="primary" disabled={act.busy || (!form.email.trim() && !form.responseId.trim())}>
          Record request
        </button>
      </form>

      <div className="card-head">
        <h2>{open ? "Open requests" : "All requests"}</h2>
        <span className="spacer" />
        <label className="small check">
          <input type="checkbox" checked={!open} onChange={(e) => setOpen(!e.target.checked)} /> Show closed
        </label>
      </div>
      <table className="table scroll-sm" aria-label="Privacy requests">
        <thead>
          <tr>
            <th>Type</th>
            <th>Person</th>
            <th>Received</th>
            <th>Deadline</th>
            <th>Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list.data.map((r) => (
            <tr key={r.id} className={r.id === selected ? "selected" : ""}>
              <td>{r.type.replace(/_/g, " ")}</td>
              <td>{r.subjectEmail ?? <span className="muted small">{r.subjectRefs.responseId?.slice(0, 8) ?? r.subjectRefs.contactId?.slice(0, 8)}</span>}</td>
              <td>{fmtDate(r.receivedAt)}</td>
              <td>
                {fmtDate(r.extendedUntil ?? r.dueAt)}{" "}
                {r.daysLeft !== null && <span className={`pill ${r.overdue ? "pill-closed" : r.daysLeft <= 7 ? "pill-draft" : "pill-open"}`}>{r.overdue ? `${-r.daysLeft} days overdue` : `${r.daysLeft} days left`}</span>}
              </td>
              <td>
                <span className={`pill pill-${r.status === "done" ? "open" : r.status === "refused" ? "closed" : "draft"}`}>{r.status.replace(/_/g, " ")}</span>
              </td>
              <td className="actions">
                <button
                  className="ghost"
                  onClick={() => {
                    setKept(null);
                    setSelected(r.id === selected ? null : r.id);
                  }}
                >
                  {r.id === selected ? "Close" : "Open"}
                </button>
              </td>
            </tr>
          ))}
          {!list.data.length && (
            <tr>
              <td colSpan={6} className="muted">
                {open ? "No open requests." : "No requests yet."}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {sel && <RequestDetail key={sel.id} r={sel} reload={reloadSelected} />}
    </div>
  );
}

function DataMap({ data }: { data: SubjectData }) {
  return (
    <section className="card" aria-label="Data found">
      <h2>{data.found ? "Data found" : "Nothing found"}</h2>
      <p className="small muted">{data.subject.emails.join(", ") || "No email"}</p>
      <ul className="locations">
        {data.locations.map((l) => (
          <li key={l.place}>
            <strong>{l.count}</strong> {l.place}
            {l.note && <span className="muted small"> ({l.note})</span>}
          </li>
        ))}
      </ul>
      {data.responses.length > 0 && (
        <table className="table compact">
          <tbody>
            {data.responses.map((r) => (
              <tr key={r.id}>
                <td>{r.surveyTitle}</td>
                <td className="small muted">{r.id}</td>
                <td>{r.status}</td>
                <td>{fmtDate(r.completedAt ?? r.startedAt)}</td>
                <td>{r.restrictedAt ? <span className="pill pill-draft">restricted</span> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data.recipients.length > 0 && (
        <details>
          <summary>Who received data that may include them ({data.recipients.length}, GDPR Art. 19)</summary>
          <ul className="small">
            {data.recipients.map((x, i) => (
              <li key={i}>
                {x.kind.replace(/_/g, " ")}: {x.detail} {x.at && <span className="muted">{fmtDate(x.at)}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function RequestDetail({ r, reload }: { r: SubjectRequest; reload: () => Promise<void> }) {
  const act = useAction(reload);
  const [data, setData] = useState<SubjectData | null>(null);
  const [notes, setNotes] = useState(r.notes ?? "");
  const ref = refOf(r);
  const qs = new URLSearchParams(ref as Record<string, string>).toString();
  const closed = r.status === "done" || r.status === "refused";
  const update = (p: Record<string, unknown>, done: string) => act.run(() => tool("update_subject_request", { requestId: r.id, ...p }), done);
  return (
    <section className="card request-detail" aria-label="Request detail">
      <div className="card-head">
        <h2>
          {r.type.replace(/_/g, " ")} request <span className="muted small">{r.id.slice(0, 8)}</span>
        </h2>
        <span className="spacer" />
        <select aria-label="Request status" value={r.status} onChange={(e) => void update({ status: e.target.value, ...(e.target.value === "refused" ? { refusalReason: prompt("Why is it refused? (told to the person, with their right to complain)") ?? "" } : {}) }, "Status changed")}>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replace(/_/g, " ")}
            </option>
          ))}
        </select>
      </div>
      <Messages error={act.error} notice={act.notice} />
      <p className="small">
        Received {fmtDate(r.receivedAt)} · due {fmtDate(r.dueAt)}
        {r.extendedUntil && ` · extended to ${fmtDate(r.extendedUntil)} (${r.extensionReason})`}
        {r.verification && ` · identity: ${r.verification.method}`}
        {r.refusalReason && ` · refused: ${r.refusalReason}`}
      </p>
      <div className="row wrap">
        <button className="ghost" onClick={() => void act.run(async () => setData(await tool<SubjectData>("find_subject_data", ref)))}>
          <Search size={15} aria-hidden="true" /> Find their data
        </button>
        <a className="button ghost" href={`/api/privacy/subject-export?${qs}&format=json`}>
          <Download size={15} aria-hidden="true" /> JSON
        </a>
        <a className="button ghost" href={`/api/privacy/subject-export?${qs}&format=csv`}>
          CSV
        </a>
        <a className="button ghost" href={`/api/privacy/subject-export?${qs}&format=html`}>
          Readable copy
        </a>
        {!closed && !r.extendedUntil && r.type !== "complaint" && (
          <button
            className="ghost"
            onClick={() => {
              const reason = prompt("Why does it need more time? (complex or numerous requests)");
              if (reason) void update({ extendMonths: 2, extensionReason: reason }, "Deadline extended by two months: tell the person now");
            }}
          >
            Extend 2 months
          </button>
        )}
      </div>
      {data && <DataMap data={data} />}
      <div className="row wrap">
        <button onClick={() => void act.run(() => tool("restrict_subject", { ...ref, restricted: true }), (x: { responses: number }) => `Restricted ${x.responses} response(s)`)}>Restrict</button>
        <button onClick={() => void act.run(() => tool("restrict_subject", { ...ref, restricted: false }), "Restriction lifted")}>Lift restriction</button>
        <button onClick={() => void act.run(() => tool("record_objection", { ...ref }), "Objection recorded; the address will not be emailed again")}>Record objection</button>
        <button onClick={() => void act.run(() => tool("withdraw_consent", { ...ref, channel: "request" }), (x: { withdrawn: number }) => `${x.withdrawn} consent decision(s) withdrawn`)}>Withdraw consent</button>
        <span className="spacer" />
        <button
          className="danger"
          onClick={() => {
            if (prompt("Erase everything about this person? Type ERASE to confirm.") !== "ERASE") return;
            void act.run(() => tool("erase_subject_data", { ...ref, requestId: r.id, confirm: true }), (x: { erased: Record<string, number> }) => `Erased: ${Object.entries(x.erased).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ") || "nothing was left"}`);
          }}
        >
          Erase their data
        </button>
      </div>
      <label className="field">
        <span className="field-label">Notes</span>
        <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      <div className="row">
        <button className="ghost" onClick={() => void update({ notes }, "Notes saved")}>
          Save notes
        </button>
        <span className="spacer" />
        {!closed && (
          <button className="primary" onClick={() => void update({ status: "done" }, "Request closed")}>
            Mark done
          </button>
        )}
      </div>
    </section>
  );
}
