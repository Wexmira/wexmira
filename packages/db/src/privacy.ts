/**
 * GDPR data subject rights on top of the Store: requests with their one-month deadline, finding everything
 * about one person (by email, response id, contact id or privacy receipt), a portable copy (JSON, CSV, HTML),
 * rectification with the old value kept only in the audit log, restriction, objection, consent withdrawal and
 * erasure with a cascade through responses, consent records, the email queue, personal links, contacts,
 * suppressions, audit-log details and cached export files. Every erasure is written to an erasure ledger
 * (keyed hashes and random ids only) that is replayed after a restore, so erased people stay erased even
 * when an older backup comes back.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { allQuestions, isAnswerable, LAWFUL_BASIS_LABELS, noticeText, text, validateAnswer, type Survey } from "@wexmira/schema";
import { now, StoreError, type Store } from "./store.js";

type Row = Record<string, any>;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const parse = <T>(v: unknown, fallback: T): T => (typeof v === "string" && v ? (JSON.parse(v) as T) : fallback);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
/**
 * Kysely needs a non-empty list for `in`. The placeholder matches no id, email or hash and is plain text
 * (PostgreSQL refuses NUL characters in text parameters).
 */
export const NONE = "#wexmira-none#";
const list = (xs: Iterable<string>) => {
  const a = [...new Set(xs)].filter(Boolean);
  return a.length ? a : [NONE];
};
const ERASED_EMAIL = "erased@erased.invalid";

// ---------------------------------------------------------------------------
// Requests (Art. 12(3): one month, extendable by two more)
// ---------------------------------------------------------------------------

export const REQUEST_TYPES = ["access", "portability", "rectification", "erasure", "restriction", "objection", "withdraw_consent", "complaint"] as const;
export type RequestType = (typeof REQUEST_TYPES)[number];
export const REQUEST_STATUSES = ["new", "verifying", "in_progress", "done", "refused"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

/** The same day next month (the last day when the month is shorter), in UTC. */
export function addMonths(iso: string, months: number): string {
  const d = new Date(iso);
  const day = d.getUTCDate();
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return t.toISOString();
}

export interface SubjectRequest {
  id: string;
  type: RequestType;
  status: RequestStatus;
  subjectEmail: string | null;
  subjectRefs: SubjectRef;
  receivedAt: string;
  dueAt: string;
  extendedUntil: string | null;
  extensionReason: string | null;
  verification: { method: string; by: string; at: string } | null;
  handledBy: string | null;
  closedAt: string | null;
  refusalReason: string | null;
  notes: string | null;
  result: unknown;
  createdBy: string | null;
  updatedAt: string;
  /** Days left until the (extended) deadline; negative when overdue; null when closed. */
  daysLeft: number | null;
  overdue: boolean;
}

export interface SubjectRef {
  email?: string;
  responseId?: string;
  contactId?: string;
}

function maskEmail(e: string): string {
  const [u = "", d = ""] = e.split("@");
  return `${u.slice(0, 1)}***@${d.replace(/^[^.]+/, (m) => `${m.slice(0, 1)}***`)}`;
}

function requestRow(r: Row, at = Date.now()): SubjectRequest {
  const deadline = str(r.extended_until) ?? String(r.due_at);
  const open = r.status !== "done" && r.status !== "refused";
  const daysLeft = open ? Math.ceil((Date.parse(deadline) - at) / 86_400_000) : null;
  return {
    id: String(r.id),
    type: r.type,
    status: r.status,
    subjectEmail: str(r.subject_email),
    subjectRefs: parse(r.subject_refs_json, {}),
    receivedAt: String(r.received_at),
    dueAt: String(r.due_at),
    extendedUntil: str(r.extended_until),
    extensionReason: str(r.extension_reason),
    verification: parse(r.verification_json, null),
    handledBy: str(r.handled_by),
    closedAt: str(r.closed_at),
    refusalReason: str(r.refusal_reason),
    notes: str(r.notes),
    result: parse(r.result_json, null),
    createdBy: str(r.created_by),
    updatedAt: String(r.updated_at),
    daysLeft,
    overdue: daysLeft !== null && daysLeft < 0,
  };
}

/** Record a request. Due date: one calendar month after receipt (complaints: acknowledge within 30 days). */
export async function createSubjectRequest(
  store: Store,
  r: { type: RequestType; email?: string; responseId?: string; contactId?: string; receivedAt?: string; notes?: string; verification?: string },
  actor = "system",
): Promise<SubjectRequest> {
  if (!REQUEST_TYPES.includes(r.type)) throw new StoreError(`type must be one of ${REQUEST_TYPES.join(", ")}`);
  if (!r.email && !r.responseId && !r.contactId) throw new StoreError("Give the person's email, a response id or a contact id");
  if (r.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email.trim())) throw new StoreError("Invalid email");
  const received = r.receivedAt ? new Date(r.receivedAt) : new Date();
  if (Number.isNaN(received.getTime())) throw new StoreError("receivedAt must be a date");
  const receivedAt = received.toISOString();
  const dueAt = r.type === "complaint" ? new Date(received.getTime() + 30 * 86_400_000).toISOString() : addMonths(receivedAt, 1);
  const id = randomUUID();
  const email = r.email?.trim().toLowerCase();
  await store.pepper();
  await store.db
    .insertInto("subject_requests")
    .values({
      id,
      type: r.type,
      status: "new",
      subject_email: email ?? null,
      subject_hash: email ? store.keyedHash(email) : null,
      subject_refs_json: JSON.stringify({ ...(r.responseId ? { responseId: r.responseId } : {}), ...(r.contactId ? { contactId: r.contactId } : {}) }),
      received_at: receivedAt,
      due_at: dueAt,
      verification_json: r.verification ? JSON.stringify({ method: r.verification, by: actor, at: now() }) : null,
      notes: r.notes ?? null,
      created_by: actor,
      updated_at: now(),
    })
    .execute();
  await store.audit(actor, "create_subject_request", id, { type: r.type, dueAt });
  return getSubjectRequest(store, id);
}

export async function getSubjectRequest(store: Store, id: string): Promise<SubjectRequest> {
  const r = await store.db.selectFrom("subject_requests").selectAll().where("id", "=", id).executeTakeFirst();
  if (!r) throw new StoreError(`No privacy request '${id}'`, "not_found");
  return requestRow(r);
}

export async function listSubjectRequests(store: Store, opts: { status?: RequestStatus[]; open?: boolean; type?: RequestType; limit?: number } = {}): Promise<SubjectRequest[]> {
  let qb = store.db.selectFrom("subject_requests").selectAll();
  if (opts.status?.length) qb = qb.where("status", "in", opts.status);
  if (opts.open) qb = qb.where("status", "not in", ["done", "refused"]);
  if (opts.type) qb = qb.where("type", "=", opts.type);
  const rows = await store.page(qb.orderBy("due_at").orderBy("id"), Math.min(opts.limit ?? 200, 1000)).execute();
  return rows.map((r) => requestRow(r));
}

/** Change status, notes, verification, extension (by up to two months, with a reason) or refusal. */
export async function updateSubjectRequest(
  store: Store,
  id: string,
  p: { status?: RequestStatus; notes?: string; verification?: string; extendMonths?: 1 | 2; extensionReason?: string; refusalReason?: string; result?: unknown },
  actor = "system",
): Promise<SubjectRequest> {
  const cur = await getSubjectRequest(store, id);
  const set: Row = { updated_at: now() };
  if (p.status) {
    if (!REQUEST_STATUSES.includes(p.status)) throw new StoreError(`status must be one of ${REQUEST_STATUSES.join(", ")}`);
    if (p.status === "refused" && !p.refusalReason && !cur.refusalReason) throw new StoreError("Give the reason for refusing (it must be told to the person, with their right to complain)");
    set.status = p.status;
    set.handled_by = actor;
    set.closed_at = p.status === "done" || p.status === "refused" ? now() : null;
  }
  if (p.notes !== undefined) set.notes = p.notes;
  if (p.refusalReason !== undefined) set.refusal_reason = p.refusalReason;
  if (p.verification) set.verification_json = JSON.stringify({ method: p.verification, by: actor, at: now() });
  if (p.result !== undefined) set.result_json = JSON.stringify(p.result);
  if (p.extendMonths) {
    if (!p.extensionReason) throw new StoreError("Extending needs a reason (complex or numerous requests); tell the person within the first month");
    if (cur.type === "complaint") throw new StoreError("Complaints can't be extended");
    set.extended_until = addMonths(cur.dueAt, p.extendMonths);
    set.extension_reason = p.extensionReason;
  }
  await store.db.updateTable("subject_requests").set(set).where("id", "=", id).execute();
  await store.audit(actor, "update_subject_request", id, { ...p, result: p.result !== undefined ? "(set)" : undefined });
  return getSubjectRequest(store, id);
}

/** Counts per type and status, time to close and overdue requests (for accountability reporting). */
export async function subjectRequestStats(store: Store, year?: number) {
  const rows = (await store.db.selectFrom("subject_requests").selectAll().execute()).map((r) => requestRow(r)).filter((r) => !year || r.receivedAt.startsWith(String(year)));
  const byType: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  const days: number[] = [];
  for (const r of rows) {
    byType[r.type] = (byType[r.type] ?? 0) + 1;
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    if (r.closedAt) days.push((Date.parse(r.closedAt) - Date.parse(r.receivedAt)) / 86_400_000);
  }
  const closedLate = rows.filter((r) => r.closedAt && r.closedAt > (r.extendedUntil ?? r.dueAt)).length;
  return {
    year: year ?? null,
    total: rows.length,
    byType,
    byStatus,
    open: rows.filter((r) => r.daysLeft !== null).length,
    overdue: rows.filter((r) => r.overdue).length,
    dueWithin7Days: rows.filter((r) => r.daysLeft !== null && r.daysLeft >= 0 && r.daysLeft <= 7).length,
    closedLate,
    averageDaysToClose: days.length ? Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10 : null,
  };
}

// ---------------------------------------------------------------------------
// Finding a person
// ---------------------------------------------------------------------------

interface Located {
  emails: Set<string>;
  hashes: Set<string>;
  contactIds: Set<string>;
  responseIds: Set<string>;
  inviteTokens: Set<string>;
  surveys: Set<string>;
  earliest: string | null;
}

async function locate(store: Store, ref: SubjectRef & { receipt?: string; narrow?: boolean }): Promise<Located> {
  await store.pepper();
  const L: Located = { emails: new Set(), hashes: new Set(), contactIds: new Set(), responseIds: new Set(), inviteTokens: new Set(), surveys: new Set(), earliest: null };
  const addEmail = (e: string | null | undefined) => {
    if (!e || e === ERASED_EMAIL) return;
    const n = e.trim().toLowerCase();
    L.emails.add(n);
    L.hashes.add(store.keyedHash(n));
  };
  if (ref.receipt) {
    const r = await store.db.selectFrom("responses").select("id").where("receipt_hash", "=", sha(ref.receipt)).executeTakeFirst();
    if (!r) throw new StoreError("Unknown privacy receipt", "not_found");
    ref = { ...ref, responseId: String(r.id) };
  }
  addEmail(ref.email);
  if (ref.contactId) L.contactIds.add(ref.contactId);
  // narrow: only the given response (respondent self-service: holding a receipt proves nothing about other responses).
  if (ref.narrow) {
    if (!ref.responseId) throw new StoreError("narrow needs a response");
    const r = await store.db.selectFrom("responses").select(["id", "survey_id", "started_at"]).where("id", "=", ref.responseId).executeTakeFirst();
    if (!r) throw new StoreError(`No response '${ref.responseId}'`, "not_found");
    L.responseIds.add(String(r.id));
    L.surveys.add(String(r.survey_id));
    L.earliest = String(r.started_at);
    return L;
  }
  if (ref.responseId) {
    const r = await store.db.selectFrom("responses").select(["id", "contact_id", "subject_hash", "invite_id"]).where("id", "=", ref.responseId).executeTakeFirst();
    if (!r) throw new StoreError(`No response '${ref.responseId}'`, "not_found");
    L.responseIds.add(String(r.id));
    if (r.contact_id) L.contactIds.add(String(r.contact_id));
    if (r.subject_hash) L.hashes.add(String(r.subject_hash));
    if (r.invite_id) L.inviteTokens.add(String(r.invite_id));
  }
  // Contacts by email, then the emails of the contacts found.
  for (const e of [...L.emails]) {
    const c = await store.db.selectFrom("contacts").select("id").where(store.emailIs("email", e)).executeTakeFirst();
    if (c) L.contactIds.add(String(c.id));
  }
  if (L.contactIds.size) for (const c of await store.db.selectFrom("contacts").select(["id", "email"]).where("id", "in", list(L.contactIds)).execute()) addEmail(String(c.email));
  // Invitation tokens (email and personal links) given to the person.
  const queue = await store.db
    .selectFrom("email_queue")
    .select(["token", "to_email"])
    .where((eb) => eb.or([eb("contact_id", "in", list(L.contactIds)), eb(sql`lower(${sql.ref("to_email")})`, "in", list(L.emails))]))
    .execute();
  for (const q of queue) L.inviteTokens.add(String(q.token));
  for (const l of await store.db.selectFrom("survey_links").select("token").where("contact_id", "in", list(L.contactIds)).execute()) L.inviteTokens.add(String(l.token));
  // Responses: by id, contact, invitation or the keyed hash of an email answer.
  const responses = await store.db
    .selectFrom("responses")
    .select(["id", "survey_id", "started_at"])
    .where((eb) => eb.or([eb("id", "in", list(L.responseIds)), eb("contact_id", "in", list(L.contactIds)), eb("invite_id", "in", list(L.inviteTokens)), eb("subject_hash", "in", list(L.hashes))]))
    .execute();
  for (const r of responses) {
    L.responseIds.add(String(r.id));
    L.surveys.add(String(r.survey_id));
    if (!L.earliest || String(r.started_at) < L.earliest) L.earliest = String(r.started_at);
  }
  return L;
}

export interface SubjectData {
  subject: { emails: string[]; contactIds: string[] };
  found: boolean;
  /** Where the person appears, with counts (the data map). */
  locations: { place: string; count: number; note?: string }[];
  contacts: { id: string; email: string; name: string | null; attributes: Record<string, string>; lists: string[]; consentSource: string | null; consentAt: string | null; lawfulBasis: string | null; restrictedAt: string | null; createdAt: string }[];
  responses: { id: string; surveyId: string; surveyTitle: string; version: number; status: string; startedAt: string; completedAt: string | null; restrictedAt: string | null; hasIp: boolean }[];
  emails: { id: string; kind: string; status: string; subject: string; campaignId: string | null; sentAt: string | null; createdAt: string }[];
  personalLinks: { surveyId: string; createdAt: string; respondedAt: string | null }[];
  consents: { id: string; surveyId: string | null; itemId: string; purposeId: string | null; granted: boolean; policyVersion: string | null; noticeSha256: string | null; source: string; createdAt: string; withdrawnAt: string | null }[];
  suppressed: { reason: string; scope: string; createdAt: string; hashed: boolean }[];
  requests: { id: string; type: string; status: string; receivedAt: string }[];
  staffAccount: boolean;
  auditEntries: number;
  /** Art. 19: who received data that may include this person (exports, read-only dashboard links, agent reads). */
  recipients: { kind: string; detail: string; at: string | null }[];
  /** Export files on this server written after the person's first response (may contain them). */
  exportFiles: { id: string; path: string; createdAt: string; deleted: boolean }[];
  uploadedFiles: string;
}

/** Everything Wexmira holds about one person (the access/erasure data map). */
export async function findSubjectData(store: Store, ref: SubjectRef & { receipt?: string }): Promise<SubjectData> {
  const L = await locate(store, ref);
  const contacts = L.contactIds.size ? await store.db.selectFrom("contacts").selectAll().where("id", "in", list(L.contactIds)).execute() : [];
  const memberships = L.contactIds.size ? await store.db.selectFrom("list_members as m").innerJoin("lists as l", "l.id", "m.list_id").select(["m.contact_id", "l.name"]).where("m.contact_id", "in", list(L.contactIds)).execute() : [];
  const responses = L.responseIds.size
    ? await store.db.selectFrom("responses as r").innerJoin("surveys as s", "s.id", "r.survey_id").select(["r.id", "r.survey_id", "s.title", "r.version", "r.status", "r.started_at", "r.completed_at", "r.restricted_at", "r.ip"]).where("r.id", "in", list(L.responseIds)).orderBy("r.started_at").execute()
    : [];
  const emails = await store.db
    .selectFrom("email_queue")
    .select(["id", "kind", "status", "subject", "campaign_id", "sent_at", "created_at"])
    .where((eb) => eb.or([eb("contact_id", "in", list(L.contactIds)), eb(sql`lower(${sql.ref("to_email")})`, "in", list(L.emails))]))
    .orderBy("created_at")
    .execute();
  const links = await store.db.selectFrom("survey_links").select(["survey_id", "created_at", "responded_at"]).where("contact_id", "in", list(L.contactIds)).execute();
  const consents = await store.db
    .selectFrom("consent_records")
    .selectAll()
    .where((eb) => eb.or([eb("response_id", "in", list(L.responseIds)), eb("contact_id", "in", list(L.contactIds)), eb("subject_hash", "in", list(L.hashes))]))
    .orderBy("created_at")
    .execute();
  const suppressed: SubjectData["suppressed"] = [];
  for (const e of L.emails) {
    const s = await store.db.selectFrom("suppressions").select(["reason", "scope", "created_at"]).where(store.emailIs("email", e)).executeTakeFirst();
    if (s) suppressed.push({ reason: String(s.reason), scope: String(s.scope), createdAt: String(s.created_at), hashed: false });
  }
  for (const h of await store.db.selectFrom("suppression_hashes").selectAll().where("hash", "in", list(L.hashes)).execute()) suppressed.push({ reason: String(h.reason), scope: String(h.scope), createdAt: String(h.created_at), hashed: true });
  const requests = await store.db.selectFrom("subject_requests").select(["id", "type", "status", "received_at"]).where("subject_hash", "in", list(L.hashes)).execute();
  const staff = L.emails.size ? await store.db.selectFrom("users").select("id").where("email", "in", list(L.emails)).executeTakeFirst() : undefined;
  const targets = list([...L.emails, ...L.contactIds, ...L.responseIds]);
  const audit = await store.db.selectFrom("audit_log").select((eb) => eb.fn.countAll().as("n")).where("target", "in", targets).executeTakeFirst();
  const since = L.earliest ?? "9999";
  const exportFiles = L.surveys.size ? await store.db.selectFrom("export_files").selectAll().where("survey_id", "in", list(L.surveys)).where("created_at", ">=", since).execute() : [];
  const recipients: SubjectData["recipients"] = [];
  if (L.surveys.size) {
    for (const a of await store.db
      .selectFrom("audit_log")
      .select(["at", "actor", "action", "target"])
      .where("target", "in", list(L.surveys))
      .where("action", "in", ["export_responses", "download_export", "read_personal_data", "export_pdf"])
      .where("at", ">=", since)
      .orderBy("at", "desc")
      .execute()
      .then((rows) => rows.slice(0, 200)))
      recipients.push({ kind: String(a.action), detail: `${a.actor} (${a.target})`, at: String(a.at) });
    for (const s of await store.db.selectFrom("dashboard_shares").select(["survey_id", "label", "created_at", "revoked_at"]).where("survey_id", "in", list(L.surveys)).execute())
      recipients.push({ kind: "dashboard_link", detail: `${s.label ?? "read-only link"} on ${s.survey_id}${s.revoked_at ? " (revoked)" : ""}`, at: String(s.created_at) });
  }
  const out: SubjectData = {
    subject: { emails: [...L.emails], contactIds: [...L.contactIds] },
    found: false,
    locations: [],
    contacts: contacts.map((c) => ({
      id: String(c.id),
      email: String(c.email),
      name: str(c.name),
      attributes: parse(c.attributes_json, {}),
      lists: memberships.filter((m) => m.contact_id === c.id).map((m) => String(m.name)),
      consentSource: str(c.consent_source),
      consentAt: str(c.consent_at),
      lawfulBasis: str(c.lawful_basis),
      restrictedAt: str(c.restricted_at),
      createdAt: String(c.created_at),
    })),
    responses: responses.map((r) => ({ id: String(r.id), surveyId: String(r.survey_id), surveyTitle: String(r.title), version: Number(r.version), status: String(r.status), startedAt: String(r.started_at), completedAt: str(r.completed_at), restrictedAt: str(r.restricted_at), hasIp: !!r.ip })),
    emails: emails.map((e) => ({ id: String(e.id), kind: String(e.kind), status: String(e.status), subject: String(e.subject), campaignId: str(e.campaign_id), sentAt: str(e.sent_at), createdAt: String(e.created_at) })),
    personalLinks: links.map((l) => ({ surveyId: String(l.survey_id), createdAt: String(l.created_at), respondedAt: str(l.responded_at) })),
    consents: consents.map((c) => ({ id: String(c.id), surveyId: str(c.survey_id), itemId: String(c.item_id), purposeId: str(c.purpose_id), granted: Number(c.granted) === 1, policyVersion: str(c.policy_version), noticeSha256: str(c.notice_sha256), source: String(c.source), createdAt: String(c.created_at), withdrawnAt: str(c.withdrawn_at) })),
    suppressed,
    requests: requests.map((r) => ({ id: String(r.id), type: String(r.type), status: String(r.status), receivedAt: String(r.received_at) })),
    staffAccount: !!staff,
    auditEntries: Number(audit?.n ?? 0),
    recipients,
    exportFiles: exportFiles.map((f) => ({ id: String(f.id), path: String(f.path), createdAt: String(f.created_at), deleted: !!f.deleted_at })),
    uploadedFiles: "Wexmira keeps no uploaded respondent files on the server: file_upload and signature answers hold file names or data inside the response, which is listed above.",
  };
  out.locations = [
    { place: "contacts", count: out.contacts.length },
    { place: "contact lists", count: memberships.length },
    { place: "responses", count: out.responses.length },
    { place: "email queue", count: out.emails.length },
    { place: "personal links", count: out.personalLinks.length },
    { place: "consent records", count: out.consents.length },
    { place: "suppression list", count: out.suppressed.length },
    { place: "privacy requests", count: out.requests.length },
    { place: "audit log entries", count: out.auditEntries },
    { place: "export files", count: out.exportFiles.filter((f) => !f.deleted).length, note: "files written after the first response; they may contain it" },
    { place: "staff account", count: out.staffAccount ? 1 : 0, note: out.staffAccount ? "a Wexmira user has this email; manage it under Users" : undefined },
  ].filter((l) => l.count > 0 || ["contacts", "responses", "email queue"].includes(l.place)) as SubjectData["locations"];
  out.found = out.contacts.length + out.responses.length + out.emails.length + out.consents.length + out.personalLinks.length + out.suppressed.length > 0;
  return out;
}

// ---------------------------------------------------------------------------
// Access and portability (Art. 15, 20)
// ---------------------------------------------------------------------------

/** Art. 15(1) information for the surveys involved: purposes, bases, recipients, transfers, retention, rights, source. */
async function art15Info(store: Store, surveyIds: string[]) {
  const instance = {
    controller: (await store.setting<string>("privacy.controllerName")) || null,
    contact: (await store.setting<string>("privacy.controllerContact")) || null,
    dpo: (await store.setting<string>("privacy.dpoContact")) || null,
    authority: (await store.setting<string>("privacy.authorityName")) || null,
    policyUrl: (await store.setting<string>("privacy.policyUrl")) || null,
  };
  const surveys = [];
  for (const id of surveyIds) {
    const { survey } = await store.getDraft(id).catch(() => ({ survey: null as Survey | null }));
    if (!survey) continue;
    const p = survey.privacy;
    const lang = survey.defaultLanguage ?? "en";
    surveys.push({
      surveyId: id,
      title: text(survey.title, lang),
      purposes: (p?.purposes ?? []).map((x) => ({ purpose: text(x.text, lang), lawfulBasis: LAWFUL_BASIS_LABELS[x.lawfulBasis] })),
      recipients: p?.recipients ?? [],
      transfers: p?.transfers ?? [],
      retention: p?.retentionText ? text(p.retentionText, lang) : p?.retention?.responsesDays ? `${p.retention.responsesDays} days after submission` : null,
      notice: noticeText(survey, lang) || null,
    });
  }
  return {
    ...instance,
    rights: "Access, rectification, erasure, restriction, objection, portability, withdrawal of consent (without affecting earlier processing) and complaint to a supervisory authority.",
    source: "From you (survey answers), or from the organisation's contact list for invitations.",
    automatedDecisions: "None by Wexmira.",
    surveys,
  };
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * A complete, machine-readable copy of the person's data: data.json (format wexmira-subject-data v1), a flat
 * data.csv (one row per answer, contact field and consent) and a readable HTML page.
 */
export async function exportSubjectData(store: Store, ref: SubjectRef & { receipt?: string }, actor = "system") {
  const found = await findSubjectData(store, ref);
  const responses = [];
  for (const r of found.responses) {
    const full = (await store.getResponse(r.id))!;
    const { survey } = await store.getPublished(r.surveyId, r.version).catch(() => ({ survey: null as Survey | null }));
    const lang = full.language ?? survey?.defaultLanguage ?? "en";
    const titles = new Map(survey ? allQuestions(survey).filter(isAnswerable).map((q) => [q.id, "title" in q && q.title ? text(q.title, lang) : q.id]) : []);
    responses.push({
      id: full.id,
      surveyId: full.surveyId,
      surveyTitle: r.surveyTitle,
      version: full.version,
      status: full.status,
      language: full.language,
      startedAt: full.startedAt,
      completedAt: full.completedAt,
      answers: Object.entries(full.answers).map(([questionId, answer]) => ({ questionId, question: titles.get(questionId) ?? questionId, answer })),
      otherText: full.otherText,
      comments: full.comments,
      hiddenFields: full.hidden,
      ip: full.ip,
      userAgent: full.userAgent,
      restrictedAt: full.restrictedAt,
    });
  }
  const emails = [];
  for (const e of found.emails) emails.push(e);
  const data = {
    format: "wexmira-subject-data",
    formatVersion: 1,
    generatedAt: new Date().toISOString(),
    subject: found.subject,
    information: await art15Info(store, [...new Set(found.responses.map((r) => r.surveyId))]),
    contacts: found.contacts,
    responses,
    consents: found.consents,
    emails,
    personalLinks: found.personalLinks,
    suppressed: found.suppressed,
    requests: found.requests,
    recipients: found.recipients,
  };
  const rows: unknown[][] = [["record", "id", "survey_id", "field", "label", "value", "time"]];
  for (const c of found.contacts) {
    rows.push(["contact", c.id, "", "email", "Email", c.email, c.createdAt]);
    if (c.name) rows.push(["contact", c.id, "", "name", "Name", c.name, c.createdAt]);
    for (const [k, v] of Object.entries(c.attributes)) rows.push(["contact", c.id, "", k, k, v, c.createdAt]);
    if (c.lists.length) rows.push(["contact", c.id, "", "lists", "Lists", c.lists.join("; "), c.createdAt]);
  }
  for (const r of responses) {
    rows.push(["response", r.id, r.surveyId, "status", "Status", r.status, r.completedAt ?? r.startedAt]);
    for (const a of r.answers) rows.push(["answer", r.id, r.surveyId, a.questionId, a.question, a.answer, r.completedAt ?? r.startedAt]);
    for (const [k, v] of Object.entries(r.hiddenFields)) rows.push(["hidden", r.id, r.surveyId, k, k, v, r.startedAt]);
    for (const [k, v] of Object.entries(r.comments)) rows.push(["comment", r.id, r.surveyId, k, k, v, r.startedAt]);
  }
  for (const c of found.consents) rows.push(["consent", c.id, c.surveyId ?? "", c.itemId, c.purposeId ?? "", c.granted ? (c.withdrawnAt ? "withdrawn" : "granted") : "refused", c.withdrawnAt ?? c.createdAt]);
  for (const e of found.emails) rows.push(["email", e.id, "", e.kind, e.subject, e.status, e.sentAt ?? e.createdAt]);
  const csv = `﻿${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Your data</title><body style="font-family:system-ui,sans-serif;max-width:860px;margin:32px auto;padding:0 20px;color:#1b1f24">
<h1>Your data</h1><p>Generated ${esc(data.generatedAt)}${data.information.controller ? ` by ${esc(data.information.controller)}` : ""}.</p>
<h2>Why we hold it</h2><ul>${data.information.surveys.map((s) => `<li><b>${esc(s.title)}</b>: ${s.purposes.map((p) => `${esc(p.purpose)} (${esc(p.lawfulBasis)})`).join("; ") || "see the survey's privacy notice"}${s.retention ? `. Kept: ${esc(s.retention)}` : ""}</li>`).join("")}</ul>
<p>${esc(data.information.rights)}</p>
${found.contacts.map((c) => `<h2>Contact record</h2><p>${esc(c.email)}${c.name ? `, ${esc(c.name)}` : ""}${c.lists.length ? `<br>Lists: ${esc(c.lists.join(", "))}` : ""}</p>`).join("")}
${responses.map((r) => `<h2>${esc(r.surveyTitle)}</h2><p class="muted">Response ${esc(r.id)}, ${esc(r.status)}, ${esc(r.completedAt ?? r.startedAt)}</p><table border="1" cellpadding="6" style="border-collapse:collapse">${r.answers.map((a) => `<tr><th align="left">${esc(a.question)}</th><td>${esc(typeof a.answer === "string" ? a.answer : JSON.stringify(a.answer))}</td></tr>`).join("")}</table>`).join("")}
${found.consents.length ? `<h2>Consent decisions</h2><ul>${found.consents.map((c) => `<li>${esc(c.itemId)}: ${c.granted ? (c.withdrawnAt ? `given ${esc(c.createdAt)}, withdrawn ${esc(c.withdrawnAt)}` : `given ${esc(c.createdAt)}`) : "not given"} (notice version ${esc(c.policyVersion ?? "-")})</li>`).join("")}</ul>` : ""}
${found.emails.length ? `<h2>Emails sent to you</h2><ul>${found.emails.map((e) => `<li>${esc(e.sentAt ?? e.createdAt)}: ${esc(e.subject)} (${esc(e.status)})</li>`).join("")}</ul>` : ""}
</body></html>`;
  await store.audit(actor, "export_subject_data", "[subject]", { responses: responses.length, contacts: found.contacts.length });
  return { data, csv, html, found };
}

// ---------------------------------------------------------------------------
// Erasure (Art. 17) and the erasure ledger
// ---------------------------------------------------------------------------

/** SQLite: checkpoint the WAL and VACUUM, so deleted rows don't linger in the file (other engines: see docs/GDPR.md). */
export async function compactDatabase(store: Store): Promise<boolean> {
  if (store.dialect !== "sqlite") return false;
  if (!(await store.setting<boolean>("privacy.vacuumAfterErase"))) return false;
  if (store.config.path === ":memory:") return false;
  await sql`pragma wal_checkpoint(TRUNCATE)`.execute(store.db).catch(() => {});
  await sql`vacuum`.execute(store.db).catch(() => {});
  await sql`pragma wal_checkpoint(TRUNCATE)`.execute(store.db).catch(() => {});
  return true;
}

export interface ErasureResult {
  responses: number;
  contacts: number;
  emails: number;
  links: number;
  consents: number;
  suppressionsHashed: number;
  auditRedacted: number;
  exportFiles: number;
  requestsMasked: number;
}

/**
 * Erase one person everywhere: responses (quota slots given back), consent records (the decision is kept
 * without identity), email queue (queued ones cancelled; address, subject and text blanked), personal links,
 * list memberships, contacts, the plain suppression entry (replaced by a keyed hash so they are never emailed
 * again), audit-log targets and details naming them, cached export files of the surveys involved, and the
 * email in privacy requests (masked). The erasure ledger keeps keyed hashes and ids so a restore can't bring
 * them back.
 */
export async function eraseSubject(store: Store, ref: SubjectRef & { receipt?: string; narrow?: boolean }, opts: { actor?: string; requestId?: string; keepSuppressed?: boolean } = {}): Promise<ErasureResult> {
  const actor = opts.actor ?? "system";
  const L = await locate(store, ref);
  const out: ErasureResult = { responses: 0, contacts: 0, emails: 0, links: 0, consents: 0, suppressionsHashed: 0, auditRedacted: 0, exportFiles: 0, requestsMasked: 0 };
  const t = now();
  const rows = L.responseIds.size ? await store.db.selectFrom("responses").select(["id", "survey_id", "status", "quotas_json"]).where("id", "in", list(L.responseIds)).execute() : [];
  await store.tx(async (q) => {
    for (const r of rows) {
      if (r.status === "complete")
        for (const quota of parse<string[]>(r.quotas_json, []))
          await q.updateTable("quota_counts").set({ count: sql`case when ${sql.ref("count")} > 0 then ${sql.ref("count")} - 1 else 0 end` }).where("survey_id", "=", String(r.survey_id)).where("quota_id", "=", quota).execute();
    }
    out.consents = Number(
      (
        await q
          .updateTable("consent_records")
          .set({ response_id: null, contact_id: null, subject_hash: null })
          .where((eb) => eb.or([eb("response_id", "in", list(L.responseIds)), eb("contact_id", "in", list(L.contactIds)), eb("subject_hash", "in", list(L.hashes))]))
          .executeTakeFirst()
      ).numUpdatedRows,
    );
    out.responses = Number((await q.deleteFrom("responses").where("id", "in", list(L.responseIds)).executeTakeFirst()).numDeletedRows);
    const inQueue = (eb: any) => eb.or([eb("contact_id", "in", list(L.contactIds)), eb(sql`lower(${sql.ref("to_email")})`, "in", list(L.emails))]);
    await q.updateTable("email_queue").set({ status: "cancelled" }).where(inQueue).where("status", "in", ["queued", "sending"]).execute();
    out.emails = Number((await q.updateTable("email_queue").set({ to_email: ERASED_EMAIL, subject: "[erased]", body_html: "", body_text: null, contact_id: null, last_error: null }).where(inQueue).executeTakeFirst()).numUpdatedRows);
    out.links = Number((await q.deleteFrom("survey_links").where("contact_id", "in", list(L.contactIds)).executeTakeFirst()).numDeletedRows);
    await q.deleteFrom("list_members").where("contact_id", "in", list(L.contactIds)).execute();
    out.contacts = Number((await q.deleteFrom("contacts").where("id", "in", list(L.contactIds)).executeTakeFirst()).numDeletedRows);
    for (const e of L.emails) await q.deleteFrom("suppressions").where(store.emailIs("email", e)).execute();
    if (opts.keepSuppressed !== false) {
      for (const e of L.emails) {
        const h = store.keyedHash(e);
        if (!(await q.selectFrom("suppression_hashes").select("hash").where("hash", "=", h).executeTakeFirst())) {
          await q.insertInto("suppression_hashes").values({ hash: h, reason: "erasure", scope: "all", created_at: t }).execute();
          out.suppressionsHashed++;
        }
      }
    }
    const targets = list([...L.emails, ...L.contactIds, ...L.responseIds]);
    out.auditRedacted += Number((await q.updateTable("audit_log").set({ target: "[erased]", detail_json: null, redacted: 1 }).where("target", "in", targets).executeTakeFirst()).numUpdatedRows);
    for (const e of L.emails) {
      const like = `%${e.replace(/[%_]/g, "")}%`;
      out.auditRedacted += Number((await q.updateTable("audit_log").set({ detail_json: null, redacted: 1 }).where(sql`lower(${sql.ref("detail_json")})`, "like", like).executeTakeFirst()).numUpdatedRows);
    }
    for (const e of L.emails) out.requestsMasked += Number((await q.updateTable("subject_requests").set({ subject_email: maskEmail(e) }).where("subject_email", "=", e).executeTakeFirst()).numUpdatedRows);
    for (const h of L.hashes) await q.insertInto("erasure_ledger").values({ id: randomUUID(), kind: "email", key_hash: h, request_id: opts.requestId ?? null, erased_at: t }).execute();
    for (const id of L.responseIds) await q.insertInto("erasure_ledger").values({ id: randomUUID(), kind: "response", key_hash: id, request_id: opts.requestId ?? null, erased_at: t }).execute();
    for (const id of L.contactIds) await q.insertInto("erasure_ledger").values({ id: randomUUID(), kind: "contact", key_hash: id, request_id: opts.requestId ?? null, erased_at: t }).execute();
  });
  // Cached exports of the surveys involved, written after the person's first response.
  if (L.surveys.size && L.earliest) {
    const files = await store.db.selectFrom("export_files").selectAll().where("survey_id", "in", list(L.surveys)).where("created_at", ">=", L.earliest).where("deleted_at", "is", null).execute();
    for (const f of files) {
      try {
        if (existsSync(String(f.path))) rmSync(String(f.path), { force: true });
      } catch {
        // reported by the retention job next time
      }
      await store.db.updateTable("export_files").set({ deleted_at: now() }).where("id", "=", String(f.id)).execute();
      out.exportFiles++;
    }
  }
  // Copies made for the person's own access requests (export_subject_data) belong to no survey: remove every one
  // that names them (email, contact id or response id).
  const needles = [...L.emails, ...L.contactIds, ...L.responseIds].map((x) => x.toLowerCase());
  if (needles.length) {
    const copies = await store.db.selectFrom("export_files").select(["id", "path"]).where("survey_id", "is", null).where("deleted_at", "is", null).execute();
    for (const f of copies) {
      let body = "";
      try {
        body = existsSync(String(f.path)) ? readFileSync(String(f.path), "utf8").toLowerCase() : "";
      } catch {
        // unreadable: left for the retention job
      }
      if (!needles.some((n) => body.includes(n))) continue;
      try {
        rmSync(String(f.path), { force: true });
      } catch {
        // reported by the retention job next time
      }
      await store.db.updateTable("export_files").set({ deleted_at: now() }).where("id", "=", String(f.id)).execute();
      out.exportFiles++;
    }
  }
  await store.audit(actor, "erase_subject", opts.requestId ?? "[subject]", out);
  await compactDatabase(store);
  return out;
}

/**
 * Apply the erasure ledger again (after restoring a backup, and when the server starts): anyone erased before
 * is removed from the restored data. Keeps the current ledger rows across a restore (restoreWithLedger).
 */
export async function replayErasureLedger(store: Store): Promise<{ responses: number; contacts: number; emails: number; consents: number }> {
  await store.pepper();
  const ledger = await store.db.selectFrom("erasure_ledger").select(["kind", "key_hash"]).execute();
  const out = { responses: 0, contacts: 0, emails: 0, consents: 0 };
  if (!ledger.length) return out;
  const hashes = new Set(ledger.filter((l) => l.kind === "email").map((l) => String(l.key_hash)));
  const responseIds = ledger.filter((l) => l.kind === "response").map((l) => String(l.key_hash));
  const contactIds = new Set(ledger.filter((l) => l.kind === "contact").map((l) => String(l.key_hash)));
  for (const c of await store.db.selectFrom("contacts").select(["id", "email"]).execute()) if (hashes.has(store.keyedHash(String(c.email)))) contactIds.add(String(c.id));
  const live = await store.db
    .selectFrom("responses")
    .select("id")
    .where((eb) => eb.or([eb("id", "in", list(responseIds)), eb("subject_hash", "in", list(hashes)), eb("contact_id", "in", list(contactIds))]))
    .execute();
  const queueHits = (await store.db.selectFrom("email_queue").select(["id", "to_email"]).where("to_email", "!=", ERASED_EMAIL).execute()).filter((e) => hashes.has(store.keyedHash(String(e.to_email)))).map((e) => String(e.id));
  const plainSupp = (await store.db.selectFrom("suppressions").select("email").execute()).filter((s) => hashes.has(store.keyedHash(String(s.email)))).map((s) => String(s.email));
  // Audit entries and privacy requests that name them (e.g. restored from a backup made before the erasure).
  const ids = new Set([...responseIds, ...contactIds, ...live.map((r) => String(r.id))]);
  const lastErased = ledger.length ? String((await store.db.selectFrom("erasure_ledger").select((eb) => eb.fn.max("erased_at").as("m")).executeTakeFirst())?.m ?? "") : "";
  const auditHits = (await store.db.selectFrom("audit_log").select(["id", "target", "detail_json"]).where((eb) => eb.or([eb("redacted", "is", null), eb("redacted", "=", 0)])).where("at", "<=", lastErased).execute())
    .filter((a) => {
      const t = str(a.target) ?? "";
      if (ids.has(t) || (t.includes("@") && hashes.has(store.keyedHash(t)))) return true;
      const d = str(a.detail_json) ?? "";
      return [...d.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].some((m) => hashes.has(store.keyedHash(m[0]))) || [...ids].some((id) => d.includes(id));
    })
    .map((a) => Number(a.id));
  const requests = (await store.db.selectFrom("subject_requests").select(["id", "subject_email"]).where("subject_hash", "in", list(hashes)).execute()).filter((r) => r.subject_email && !String(r.subject_email).includes("***"));
  if (!live.length && !contactIds.size && !queueHits.length && !plainSupp.length && !auditHits.length && !requests.length) return out;
  const t = now();
  await store.tx(async (q) => {
    out.consents = Number((await q.updateTable("consent_records").set({ response_id: null, contact_id: null, subject_hash: null }).where((eb) => eb.or([eb("response_id", "in", list(live.map((r) => String(r.id)))), eb("subject_hash", "in", list(hashes))])).executeTakeFirst()).numUpdatedRows);
    out.responses = Number((await q.deleteFrom("responses").where("id", "in", list(live.map((r) => String(r.id)))).executeTakeFirst()).numDeletedRows);
    await q.updateTable("email_queue").set({ status: "cancelled" }).where("id", "in", list(queueHits)).where("status", "in", ["queued", "sending"]).execute();
    out.emails = Number((await q.updateTable("email_queue").set({ to_email: ERASED_EMAIL, subject: "[erased]", body_html: "", body_text: null, contact_id: null }).where((eb) => eb.or([eb("id", "in", list(queueHits)), eb("contact_id", "in", list(contactIds))])).executeTakeFirst()).numUpdatedRows);
    await q.deleteFrom("survey_links").where("contact_id", "in", list(contactIds)).execute();
    await q.deleteFrom("list_members").where("contact_id", "in", list(contactIds)).execute();
    out.contacts = Number((await q.deleteFrom("contacts").where("id", "in", list(contactIds)).executeTakeFirst()).numDeletedRows);
    for (const e of plainSupp) {
      const h = store.keyedHash(e);
      await q.deleteFrom("suppressions").where("email", "=", e).execute();
      if (!(await q.selectFrom("suppression_hashes").select("hash").where("hash", "=", h).executeTakeFirst())) await q.insertInto("suppression_hashes").values({ hash: h, reason: "erasure", scope: "all", created_at: t }).execute();
    }
    for (let i = 0; i < auditHits.length; i += 500) await q.updateTable("audit_log").set({ target: "[erased]", detail_json: null, redacted: 1 }).where("id", "in", auditHits.slice(i, i + 500)).execute();
    for (const r of requests) await q.updateTable("subject_requests").set({ subject_email: maskEmail(String(r.subject_email)) }).where("id", "=", String(r.id)).execute();
  });
  await store.audit("system", "replay_erasure_ledger", undefined, { ...out, auditRedacted: auditHits.length, requestsMasked: requests.length });
  await compactDatabase(store);
  return out;
}

// ---------------------------------------------------------------------------
// Restriction (Art. 18), objection (Art. 21), rectification (Art. 16), consent withdrawal (Art. 7(3))
// ---------------------------------------------------------------------------

/** Restrict (or lift the restriction on) everything about a person: kept, but not exported, analysed, emailed or shown to agents. */
export async function restrictSubject(store: Store, ref: SubjectRef & { receipt?: string; narrow?: boolean }, restricted: boolean, actor = "system"): Promise<{ responses: number; contacts: number }> {
  const L = await locate(store, ref);
  const value = restricted ? now() : null;
  const responses = Number((await store.db.updateTable("responses").set({ restricted_at: value }).where("id", "in", list(L.responseIds)).executeTakeFirst()).numUpdatedRows);
  const contacts = Number((await store.db.updateTable("contacts").set({ restricted_at: value }).where("id", "in", list(L.contactIds)).executeTakeFirst()).numUpdatedRows);
  if (restricted) await store.db.updateTable("email_queue").set({ status: "cancelled" }).where("contact_id", "in", list(L.contactIds)).where("status", "=", "queued").execute();
  await store.audit(actor, restricted ? "restrict_subject" : "lift_restriction", "[subject]", { responses, contacts });
  return { responses, contacts };
}

/**
 * Objection: the person objects to processing (absolute for direct marketing). Their address goes on the
 * suppression list (never emailed again) and an "objection" decision is recorded for each of their responses.
 */
export async function recordObjection(store: Store, ref: SubjectRef & { receipt?: string }, opts: { purposeId?: string; actor?: string; restrict?: boolean } = {}) {
  const actor = opts.actor ?? "system";
  const L = await locate(store, ref);
  for (const e of L.emails) await store.suppress(e, "manual", "objection (GDPR Art. 21)");
  const responses = L.responseIds.size ? await store.db.selectFrom("responses").select(["id", "survey_id", "version", "subject_hash", "contact_id"]).where("id", "in", list(L.responseIds)).execute() : [];
  for (const r of responses)
    await store.db
      .insertInto("consent_records")
      .values({ id: randomUUID(), survey_id: String(r.survey_id), survey_version: Number(r.version), response_id: String(r.id), contact_id: str(r.contact_id), subject_hash: str(r.subject_hash), item_id: `objection:${opts.purposeId ?? "all"}`, purpose_id: opts.purposeId ?? null, granted: 0, source: "objection", created_at: now() })
      .execute();
  const restricted = opts.restrict ? await restrictSubject(store, ref, true, actor) : null;
  await store.audit(actor, "record_objection", "[subject]", { purposeId: opts.purposeId ?? null, emails: L.emails.size, responses: responses.length });
  return { suppressed: L.emails.size, responses: responses.length, restricted };
}

/** Correct answers of one response. A reason is required; the old values go to the audit log only. */
export async function rectifyResponse(store: Store, responseId: string, answers: Record<string, unknown>, reason: string, actor = "system") {
  if (!reason?.trim()) throw new StoreError("Give the reason for the correction (it is kept in the audit log)");
  const r = await store.getResponse(responseId);
  if (!r) throw new StoreError(`No response '${responseId}'`, "not_found");
  if (r.restrictedAt) throw new StoreError("This response is restricted; lift the restriction before changing it", "conflict");
  const { survey } = await store.getPublished(r.surveyId, r.version);
  const qs = new Map(allQuestions(survey).filter(isAnswerable).map((q) => [q.id, q]));
  const problems: string[] = [];
  for (const [id, v] of Object.entries(answers)) {
    const q = qs.get(id);
    if (!q) problems.push(`'${id}' is not a question of version ${r.version}`);
    else if (v !== null) {
      const m = validateAnswer(q, v as never);
      if (m) problems.push(`${id}: ${m}`);
    }
  }
  if (problems.length) throw new StoreError(problems.join("; "), "invalid", problems);
  const before = Object.fromEntries(Object.keys(answers).map((k) => [k, r.answers[k] ?? null]));
  const row = await store.db.selectFrom("responses").select(["answers_json", "sealed_json"]).where("id", "=", responseId).executeTakeFirstOrThrow();
  const plain = parse<Record<string, unknown>>(row.answers_json, {});
  const sealedKeys = new Set<string>();
  let sealed: Record<string, unknown> = {};
  if (typeof row.sealed_json === "string" && row.sealed_json && store.secrets) {
    sealed = store.secrets.decrypt<Record<string, unknown>>(row.sealed_json);
    for (const k of Object.keys(sealed)) sealedKeys.add(k);
  }
  for (const [k, v] of Object.entries(answers)) {
    const target = sealedKeys.has(k) ? sealed : plain;
    if (v === null) delete target[k];
    else target[k] = v;
  }
  await store.db
    .updateTable("responses")
    .set({ answers_json: JSON.stringify(plain), ...(sealedKeys.size ? { sealed_json: store.secrets!.encrypt(sealed) } : {}), updated_at: now() })
    .where("id", "=", responseId)
    .execute();
  await store.audit(actor, "rectify_response", responseId, { reason, before, after: answers });
  return (await store.getResponse(responseId))!;
}

/** Correct a contact's email, name or attributes (reason required; old values only in the audit log). */
export async function rectifyContact(store: Store, contactId: string, patch: { email?: string; name?: string | null; attributes?: Record<string, string> }, reason: string, actor = "system") {
  if (!reason?.trim()) throw new StoreError("Give the reason for the correction (it is kept in the audit log)");
  const c = await store.getContact(contactId);
  if (!c) throw new StoreError(`No contact '${contactId}'`, "not_found");
  const set: Row = {};
  if (patch.email !== undefined) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(patch.email.trim())) throw new StoreError("Invalid email");
    const taken = await store.db.selectFrom("contacts").select("id").where(store.emailIs("email", patch.email)).where("id", "!=", contactId).executeTakeFirst();
    if (taken) throw new StoreError("Another contact has that email", "conflict");
    set.email = patch.email.trim();
  }
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.attributes !== undefined) set.attributes_json = JSON.stringify(patch.attributes);
  if (!Object.keys(set).length) throw new StoreError("Nothing to change");
  await store.db.updateTable("contacts").set(set).where("id", "=", contactId).execute();
  await store.audit(actor, "rectify_contact", contactId, { reason, before: { email: c.email, name: c.name, attributes: c.attributes }, after: patch });
  return (await store.getContact(contactId))!;
}

export async function listConsentRecords(store: Store, opts: { surveyId?: string; responseId?: string; email?: string; itemId?: string; limit?: number; offset?: number } = {}) {
  let qb = store.db.selectFrom("consent_records").selectAll();
  if (opts.surveyId) qb = qb.where("survey_id", "=", opts.surveyId);
  if (opts.responseId) qb = qb.where("response_id", "=", opts.responseId);
  if (opts.itemId) qb = qb.where("item_id", "=", opts.itemId);
  if (opts.email) {
    await store.pepper();
    qb = qb.where("subject_hash", "=", store.keyedHash(opts.email));
  }
  const total = Number((await qb.clearSelect().select((eb) => eb.fn.countAll().as("n")).executeTakeFirst())?.n ?? 0);
  const rows = await store.page(qb.orderBy("created_at", "desc").orderBy("id"), Math.min(opts.limit ?? 100, 1000), opts.offset ?? 0).execute();
  return {
    total,
    records: rows.map((c) => ({
      id: String(c.id),
      surveyId: str(c.survey_id),
      surveyVersion: c.survey_version === null ? null : Number(c.survey_version),
      responseId: str(c.response_id),
      itemId: String(c.item_id),
      purposeId: str(c.purpose_id),
      granted: Number(c.granted) === 1,
      policyVersion: str(c.policy_version),
      noticeSha256: str(c.notice_sha256),
      language: str(c.language),
      source: String(c.source),
      createdAt: String(c.created_at),
      withdrawnAt: str(c.withdrawn_at),
      withdrawalChannel: str(c.withdrawal_channel),
    })),
  };
}

/**
 * Withdraw consent (all items, or one) for a response, a person or a receipt. The records keep the original
 * decision and get a withdrawal time. When the purpose relied on consent the response is restricted at once and
 * an erasure request is opened (it can't be used any more).
 */
export async function withdrawConsent(store: Store, ref: SubjectRef & { receipt?: string; narrow?: boolean }, opts: { itemId?: string; channel?: string; actor?: string } = {}) {
  const actor = opts.actor ?? "system";
  const L = await locate(store, ref);
  let qb = store.db
    .updateTable("consent_records")
    .set({ withdrawn_at: now(), withdrawal_channel: opts.channel ?? "web" })
    .where("granted", "=", 1)
    .where("withdrawn_at", "is", null)
    .where((eb) => eb.or([eb("response_id", "in", list(L.responseIds)), eb("contact_id", "in", list(L.contactIds)), eb("subject_hash", "in", list(L.hashes))]));
  if (opts.itemId) qb = qb.where("item_id", "=", opts.itemId);
  const withdrawn = Number((await qb.executeTakeFirst()).numUpdatedRows);
  let request: SubjectRequest | null = null;
  let restricted = 0;
  if (withdrawn && L.responseIds.size) {
    // Did any withdrawn item cover a purpose based on consent (or was required to take part)?
    const surveys = await store.db.selectFrom("responses").select(["id", "survey_id", "version"]).where("id", "in", list(L.responseIds)).execute();
    let onConsent = false;
    for (const r of surveys) {
      const { survey } = await store.getPublished(String(r.survey_id), Number(r.version)).catch(() => ({ survey: null as Survey | null }));
      const items = (survey?.privacy?.consent?.items ?? []).filter((i) => !opts.itemId || i.id === opts.itemId);
      const bases = new Map((survey?.privacy?.purposes ?? []).map((p) => [p.id, p.lawfulBasis]));
      if (items.some((i) => i.required || (i.purposeId && bases.get(i.purposeId) === "consent"))) onConsent = true;
    }
    if (onConsent) {
      restricted = (await restrictSubject(store, ref, true, actor)).responses;
      request = await createSubjectRequest(store, { type: "erasure", ...(ref.email ? { email: ref.email } : {}), responseId: [...L.responseIds][0]!, notes: `Opened automatically: consent withdrawn (${opts.itemId ?? "all items"}) via ${opts.channel ?? "web"}. The answers are restricted until erased.` }, actor);
    }
  }
  await store.audit(actor, "withdraw_consent", "[subject]", { itemId: opts.itemId ?? null, withdrawn, channel: opts.channel ?? "web" });
  return { withdrawn, restricted, erasureRequest: request?.id ?? null };
}

/** The response behind a privacy receipt token (respondent self-service). */
export async function responseByReceipt(store: Store, receipt: string) {
  if (!/^wxr_[A-Za-z0-9_-]{20,40}$/.test(receipt)) return null;
  const r = await store.db.selectFrom("responses").select("id").where("receipt_hash", "=", sha(receipt)).executeTakeFirst();
  return r ? store.getResponse(String(r.id)) : null;
}
