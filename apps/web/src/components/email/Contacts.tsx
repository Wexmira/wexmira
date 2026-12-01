/** Contacts and lists: CSV import with consent source, search, list membership, erasure. */
import { useMemo, useState } from "react";
import { tool } from "../../api";
import { useCan } from "../../auth";
import { fmtDate } from "../../util";
import { contactsFromCsv, Messages, parseCsv, useAction, useLoad, type Contact, type ContactList } from "./shared";
import { BookUser, SearchX } from "lucide-react";
import { EmptyState } from "../ui";

const PAGE = 50;

export function Contacts() {
  const canEdit = useCan("editor");
  const isAdmin = useCan("admin");
  const lists = useLoad(() => tool<ContactList[]>("list_contact_lists"), [], []);
  const [listId, setListId] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const contacts = useLoad(() => tool<{ total: number; contacts: Contact[] }>("list_contacts", { ...(listId ? { listId } : {}), ...(search ? { search } : {}), limit: PAGE, offset }), [listId, search, offset], { total: 0, contacts: [] });
  const reloadAll = async () => {
    await Promise.all([lists.reload(), contacts.reload()]);
  };
  const { run, error, notice, busy } = useAction(reloadAll);
  const [picked, setPicked] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const list = lists.data.find((l) => l.id === listId);

  const pick = (id: string, on: boolean) => setPicked(on ? [...picked, id] : picked.filter((x) => x !== id));
  const choose = (id: string) => {
    setListId(id);
    setOffset(0);
    setPicked([]);
  };

  return (
    <div className="split">
      <aside className="card side" aria-label="Lists">
        <h3>Lists</h3>
        <button className={`side-item ${listId === "" ? "on" : ""}`} onClick={() => choose("")}>
          All contacts
        </button>
        {lists.data.map((l) => (
          <button key={l.id} className={`side-item ${listId === l.id ? "on" : ""}`} onClick={() => choose(l.id)}>
            {l.name} <span className="count">{l.members}</span>
          </button>
        ))}
        {canEdit && (
          <button className="primary" onClick={() => setImporting(!importing)}>
            Import contacts
          </button>
        )}
      </aside>

      <section>
        <Messages error={error || lists.error || contacts.error} notice={notice} />
        {importing && <Import lists={lists.data} defaultList={listId} onDone={(msg, id) => run(async () => (setImporting(false), id && choose(id)), msg)} />}
        <div className="filters">
          <h2 className="grow">{list ? list.name : "All contacts"}</h2>
          <input
            className="search"
            type="search"
            placeholder="Search email or name"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setOffset(0);
            }}
            aria-label="Search contacts"
          />
          {list && canEdit && (
            <>
              <button
                className="ghost"
                onClick={() => {
                  const name = prompt("New name for the list", list.name);
                  if (name?.trim()) void run(() => tool("rename_contact_list", { listId: list.id, name: name.trim() }), "List renamed.");
                }}
              >
                Rename
              </button>
              <button className="ghost danger" onClick={() => confirm(`Delete the list "${list.name}"? The contacts stay in your address book.`) && run(() => tool("delete_contact_list", { listId: list.id, confirm: true }).then(() => choose("")), "List deleted.")}>
                Delete list
              </button>
            </>
          )}
        </div>
        {list && canEdit && picked.length > 0 && (
          <p className="row">
            <span className="small">{picked.length} selected</span>
            <button onClick={() => run(() => tool("remove_from_list", { listId: list.id, contactIds: picked }).then(() => setPicked([])), `${picked.length} removed from ${list.name}.`)}>Remove from list</button>
          </p>
        )}
        <table className="table scroll-sm" aria-label="Contacts">
          <thead>
            <tr>
              {list && canEdit && <th />}
              <th>Email</th>
              <th>Name</th>
              <th className="hide-sm">Attributes</th>
              <th className="hide-sm">Consent</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {contacts.data.contacts.map((c) => (
              <tr key={c.id} className={c.suppressed ? "dim" : ""}>
                {list && canEdit && (
                  <td>
                    <input type="checkbox" checked={picked.includes(c.id)} onChange={(e) => pick(c.id, e.target.checked)} aria-label={`Select ${c.email}`} />
                  </td>
                )}
                <td>
                  {c.email} {c.suppressed && <span className={`pill pill-sup-${c.suppressed}`}>{c.suppressed}</span>}
                </td>
                <td>{c.name ?? <span className="muted">–</span>}</td>
                <td className="hide-sm cell" title={Object.entries(c.attributes).map(([k, v]) => `${k}: ${v}`).join("\n")}>
                  {Object.entries(c.attributes)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(", ")}
                </td>
                <td className="hide-sm small" title={c.consentAt ? fmtDate(c.consentAt) : ""}>
                  {c.consentSource ?? "–"}
                </td>
                <td className="actions">
                  {isAdmin && (
                    <button className="ghost danger" onClick={() => confirm(`Erase ${c.email}? They leave every list and emails waiting to them are cancelled. Their survey answers are kept.`) && run(() => tool("delete_contact", { contactId: c.id, confirm: true }), `${c.email} erased.`)}>
                      Erase
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {contacts.loaded && !contacts.data.contacts.length && (
              <tr>
                <td colSpan={6} className="center">
                  <EmptyState icon={search ? SearchX : BookUser} title={search ? "No match." : "No contacts yet."}>
                    {search ? "Try another name or address." : "Import a CSV file with an email column."}
                  </EmptyState>
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {contacts.data.total > PAGE && (
          <div className="row pager">
            <button disabled={offset === 0 || busy} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              Previous
            </button>
            <span className="small muted">
              {offset + 1}–{Math.min(offset + PAGE, contacts.data.total)} of {contacts.data.total}
            </span>
            <button disabled={offset + PAGE >= contacts.data.total || busy} onClick={() => setOffset(offset + PAGE)}>
              Next
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

/** Paste or upload a CSV, pick or name a list, record the consent source, import in chunks. */
function Import({ lists, defaultList, onDone }: { lists: ContactList[]; defaultList: string; onDone: (msg: string, listId: string | null) => void }) {
  const [text, setText] = useState("");
  const [target, setTarget] = useState(defaultList || "new");
  const [newName, setNewName] = useState("");
  const [consent, setConsent] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => (text.trim() ? contactsFromCsv(parseCsv(text)) : null), [text]);

  const go = async () => {
    if (!parsed?.contacts.length) return;
    setBusy(true);
    setError("");
    try {
      let listId: string | null = target === "new" ? null : target || null;
      let imported = 0;
      let suppressed = 0;
      const rejected: string[] = [];
      for (let i = 0; i < parsed.contacts.length; i += 1000) {
        const r = await tool<{ listId: string | null; imported: number; suppressed: number; rejected: { email: string }[] }>("import_contacts", {
          contacts: parsed.contacts.slice(i, i + 1000),
          consentSource: consent,
          ...(listId ? { listId } : target === "new" && newName.trim() ? { listName: newName.trim() } : {}),
        });
        listId = r.listId ?? listId;
        imported += r.imported;
        suppressed += r.suppressed;
        rejected.push(...r.rejected.map((x) => x.email));
      }
      onDone(`Imported ${imported} contacts${suppressed ? ` (${suppressed} unsubscribed, so they won't be emailed)` : ""}${rejected.length ? `; skipped ${rejected.length} invalid: ${rejected.slice(0, 5).join(", ")}` : ""}.`, listId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card stack" aria-label="Import contacts">
      <h2>Import contacts</h2>
      <p className="muted small">
        A CSV file with a header row: <code>email</code> (required), <code>name</code>, and any other columns (e.g. <code>customer_id</code>, <code>segment</code>). Other columns become attributes that fill hidden fields and{" "}
        <code>{"{{contact.x}}"}</code> merge tags.
      </p>
      <label>
        CSV file
        <input
          type="file"
          accept=".csv,text/csv,.txt"
          aria-label="CSV file"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) setText(await f.text());
          }}
        />
      </label>
      <label>
        Or paste
        <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={"email,name,segment\nann@example.com,Ann Perera,smb"} aria-label="Paste CSV" className="mono" />
      </label>
      {parsed?.problem && <p className="error">{parsed.problem}</p>}
      {parsed && !parsed.problem && <p className="small">{parsed.contacts.length} contacts found.</p>}
      <div className="grid-2">
        <label>
          Add to list
          <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Target list">
            <option value="new">New list…</option>
            <option value="">No list</option>
            {lists.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </label>
        {target === "new" && (
          <label>
            New list name
            <input required value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. Q1 customers" aria-label="New list name" />
          </label>
        )}
      </div>
      <label>
        Where consent came from (required)
        <input required value={consent} onChange={(e) => setConsent(e.target.value)} placeholder="e.g. customer database, existing relationship" aria-label="Consent source" />
      </label>
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button className="primary" disabled={busy || !parsed?.contacts.length || !consent.trim() || (target === "new" && !newName.trim())} onClick={go}>
          {busy ? "Importing…" : `Import ${parsed?.contacts.length ?? 0} contacts`}
        </button>
      </div>
    </div>
  );
}
