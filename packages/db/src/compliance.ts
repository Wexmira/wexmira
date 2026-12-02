/**
 * Accountability helpers: the breach register (72-hour clock, scope from the audit log, notice templates),
 * data flows and the sub-processor register, security alerts, the Art. 30 record of processing, DPIA
 * screening and draft, the GDPR compliance checklist and per-survey access (least privilege).
 *
 * The generated documents are drafts for the organisation to check and complete; they are not legal advice.
 */
import { createHash, randomUUID } from "node:crypto";
import { dataInventory, dpiaScreening, externalResources, LAWFUL_BASIS_LABELS, personalDataReasons, privacyProblems, text, type Survey } from "@wexmira/schema";
import { describeDb } from "./config.js";
import { listSubjectRequests } from "./privacy.js";
import { listBackups } from "./retention.js";
import { now, StoreError, type Store, type UserRow } from "./store.js";

type Row = Record<string, any>;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const parse = <T>(v: unknown, fallback: T): T => (typeof v === "string" && v ? (JSON.parse(v) as T) : fallback);
const HOUR = 3_600_000;

// ---------------------------------------------------------------------------
// Breach register (Art. 33-34)
// ---------------------------------------------------------------------------

export const BREACH_STATUSES = ["open", "assessing", "notified", "not_reportable", "closed"] as const;
export type BreachStatus = (typeof BREACH_STATUSES)[number];
export const BREACH_RISKS = ["unlikely", "risk", "high"] as const;

export interface Breach {
  id: string;
  title: string;
  description: string | null;
  status: BreachStatus;
  detectedAt: string;
  awareAt: string;
  deadlineAt: string;
  risk: (typeof BREACH_RISKS)[number] | null;
  dataCategories: string[];
  subjectsEstimate: number | null;
  consequences: string | null;
  measures: string | null;
  decision: string | null;
  authorityNotifiedAt: string | null;
  subjectsNotifiedAt: string | null;
  createdBy: string | null;
  updatedAt: string;
  hoursLeft: number | null;
  overdue: boolean;
}

function breachRow(r: Row, at = Date.now()): Breach {
  const open = !r.authority_notified_at && !["not_reportable", "closed"].includes(String(r.status));
  const hoursLeft = open ? Math.round(((Date.parse(String(r.deadline_at)) - at) / HOUR) * 10) / 10 : null;
  return {
    id: String(r.id),
    title: String(r.title),
    description: str(r.description),
    status: r.status,
    detectedAt: String(r.detected_at),
    awareAt: String(r.aware_at),
    deadlineAt: String(r.deadline_at),
    risk: (str(r.risk) as Breach["risk"]) ?? null,
    dataCategories: parse(r.data_json, []),
    subjectsEstimate: r.subjects_estimate === null || r.subjects_estimate === undefined ? null : Number(r.subjects_estimate),
    consequences: str(r.consequences),
    measures: str(r.measures),
    decision: str(r.decision),
    authorityNotifiedAt: str(r.authority_notified_at),
    subjectsNotifiedAt: str(r.subjects_notified_at),
    createdBy: str(r.created_by),
    updatedAt: String(r.updated_at),
    hoursLeft,
    overdue: hoursLeft !== null && hoursLeft < 0,
  };
}

type BreachPatch = Partial<{ title: string; description: string; status: BreachStatus; risk: Breach["risk"]; dataCategories: string[]; subjectsEstimate: number; consequences: string; measures: string; decision: string; authorityNotifiedAt: string; subjectsNotifiedAt: string }>;

function breachSet(p: BreachPatch): Row {
  const set: Row = {};
  if (p.title !== undefined) set.title = p.title.slice(0, 250);
  if (p.description !== undefined) set.description = p.description;
  if (p.status !== undefined) {
    if (!BREACH_STATUSES.includes(p.status)) throw new StoreError(`status must be one of ${BREACH_STATUSES.join(", ")}`);
    set.status = p.status;
  }
  if (p.risk !== undefined) {
    if (p.risk !== null && !BREACH_RISKS.includes(p.risk)) throw new StoreError(`risk must be one of ${BREACH_RISKS.join(", ")}`);
    set.risk = p.risk;
  }
  if (p.dataCategories !== undefined) set.data_json = JSON.stringify(p.dataCategories);
  if (p.subjectsEstimate !== undefined) set.subjects_estimate = p.subjectsEstimate;
  if (p.consequences !== undefined) set.consequences = p.consequences;
  if (p.measures !== undefined) set.measures = p.measures;
  if (p.decision !== undefined) set.decision = p.decision;
  for (const [k, col] of [["authorityNotifiedAt", "authority_notified_at"], ["subjectsNotifiedAt", "subjects_notified_at"]] as const) {
    const v = p[k];
    if (v !== undefined) {
      if (Number.isNaN(Date.parse(v))) throw new StoreError(`${k} must be a date`);
      set[col] = new Date(v).toISOString();
    }
  }
  return set;
}

/** Record a breach (every breach, also ones that need no notification: Art. 33(5)). Deadline: aware + privacy.breachHours (72). */
export async function logBreach(store: Store, b: BreachPatch & { title: string; detectedAt?: string; awareAt?: string }, actor = "system"): Promise<Breach> {
  if (!b.title?.trim()) throw new StoreError("Give the breach a short title");
  const aware = b.awareAt ? new Date(b.awareAt) : new Date();
  if (Number.isNaN(aware.getTime())) throw new StoreError("awareAt must be a date");
  const hours = await store.setting<number>("privacy.breachHours");
  const id = randomUUID();
  await store.db
    .insertInto("breaches")
    .values({ id, status: "open", detected_at: b.detectedAt ? new Date(b.detectedAt).toISOString() : aware.toISOString(), aware_at: aware.toISOString(), deadline_at: new Date(aware.getTime() + hours * HOUR).toISOString(), created_by: actor, updated_at: now(), title: b.title.trim().slice(0, 250), ...breachSet({ ...b, title: b.title.trim() }) })
    .execute();
  await store.audit(actor, "log_breach", id, { title: b.title });
  return getBreach(store, id);
}

export async function getBreach(store: Store, id: string): Promise<Breach> {
  const r = await store.db.selectFrom("breaches").selectAll().where("id", "=", id).executeTakeFirst();
  if (!r) throw new StoreError(`No breach '${id}'`, "not_found");
  return breachRow(r);
}

export async function updateBreach(store: Store, id: string, p: BreachPatch, actor = "system"): Promise<Breach> {
  await getBreach(store, id);
  await store.db.updateTable("breaches").set({ ...breachSet(p), updated_at: now() }).where("id", "=", id).execute();
  await store.audit(actor, "update_breach", id, p);
  return getBreach(store, id);
}

export async function listBreaches(store: Store): Promise<Breach[]> {
  return (await store.db.selectFrom("breaches").selectAll().orderBy("aware_at", "desc").execute()).map((r) => breachRow(r));
}

/** Who and what a breach may have touched in a time window (optionally some surveys), from the data and the audit log. */
export async function breachScope(store: Store, w: { since: string; until?: string; surveyIds?: string[] }) {
  const since = new Date(w.since).toISOString();
  const until = w.until ? new Date(w.until).toISOString() : new Date().toISOString();
  const surveys = w.surveyIds?.length ? w.surveyIds : (await store.listSurveys({ includeArchived: true })).map((s) => s.id);
  const perSurvey = [];
  const classes = new Set<string>();
  let responses = 0;
  let identified = 0;
  for (const id of surveys) {
    const { survey } = await store.getDraft(id).catch(() => ({ survey: null as Survey | null }));
    if (!survey) continue;
    const rows = await store.db.selectFrom("responses").select(["contact_id", "ip"]).where("survey_id", "=", id).where("started_at", "<=", until).execute();
    if (!rows.length) continue;
    const inv = dataInventory(survey).filter((i) => i.dataClass !== "none");
    for (const i of inv) classes.add(i.dataClass);
    responses += rows.length;
    identified += rows.filter((r) => r.contact_id).length;
    perSurvey.push({ surveyId: id, title: text(survey.title, survey.defaultLanguage ?? "en"), responses: rows.length, identified: rows.filter((r) => r.contact_id).length, withIp: rows.filter((r) => r.ip).length, personalQuestions: inv.map((i) => `${i.questionId} (${i.dataClass})`) });
  }
  const contacts = Number((await store.db.selectFrom("contacts").select((eb) => eb.fn.countAll().as("n")).executeTakeFirst())?.n ?? 0);
  const audit = await store.db.selectFrom("audit_log").select(["at", "actor", "action", "target"]).where("at", ">=", since).where("at", "<=", until).where("action", "in", ["read_personal_data", "export_responses", "download_export", "export_pdf", "export_subject_data", "create_api_token", "login", "login_failed", "update_settings", "restore_database", "copy_database"]).orderBy("at").execute();
  const actors: Record<string, number> = {};
  for (const a of audit) actors[String(a.actor)] = (actors[String(a.actor)] ?? 0) + 1;
  return {
    window: { since, until },
    surveys: perSurvey,
    responses,
    identifiedResponses: identified,
    contacts,
    dataClasses: [...classes],
    accessInWindow: { events: audit.length, byActor: actors, exports: audit.filter((a) => /export|download/.test(String(a.action))).length, agentReads: audit.filter((a) => a.action === "read_personal_data" && String(a.actor).startsWith("mcp")).length },
    note: "Upper bounds from stored data and the audit log. Narrow the window or surveys to what the incident actually touched.",
  };
}

/** Draft notification letters (to the supervisory authority, Art. 33(3), or to the people affected, Art. 34(2)). */
export async function breachNotice(store: Store, id: string, kind: "authority" | "individuals"): Promise<string> {
  const b = await getBreach(store, id);
  const org = (await store.setting<string>("privacy.controllerName")) || "[organisation]";
  const contact = (await store.setting<string>("privacy.dpoContact")) || (await store.setting<string>("privacy.controllerContact")) || "[contact]";
  const authority = (await store.setting<string>("privacy.authorityName")) || "[supervisory authority]";
  const cats = b.dataCategories.length ? b.dataCategories.join(", ") : "[categories of personal data]";
  if (kind === "authority")
    return `# Personal data breach notification (GDPR Art. 33)

To: ${authority}
From: ${org}, contact: ${contact}
Date: ${new Date().toISOString().slice(0, 10)}

1. **What happened:** ${b.description ?? b.title}
2. **When:** detected ${b.detectedAt}; we became aware ${b.awareAt}.${b.overdue ? " This notice is later than 72 hours; reasons for the delay: [explain]." : ""}
3. **Categories and approximate number of people:** ${b.subjectsEstimate ?? "[number]"} people (survey respondents and/or contacts).
4. **Categories and approximate number of records:** ${cats}.
5. **Likely consequences:** ${b.consequences ?? "[describe]"}
6. **Measures taken or proposed:** ${b.measures ?? "[describe, including steps to limit harm]"}
7. **Contact for more information:** ${contact}
8. **Will individuals be informed?** ${b.risk === "high" ? "Yes (high risk)" : "[yes/no and why]"}

Information may be provided in phases (Art. 33(4)). _Draft generated by Wexmira; check it before sending. Not legal advice._
`;
  return `# About your personal data

Dear [name],

We are writing to tell you about a security incident at ${org} that involved your personal data.

**What happened:** ${b.description ?? b.title}

**What information was involved:** ${cats}

**What it could mean for you:** ${b.consequences ?? "[likely consequences in plain words]"}

**What we have done:** ${b.measures ?? "[measures]"}

**What you can do:** [practical advice, e.g. watch for suspicious emails, change passwords]

**Contact:** ${contact}. You can also complain to ${authority}.

_Draft generated by Wexmira; check it before sending. Not legal advice._
`;
}

// ---------------------------------------------------------------------------
// Data flows and sub-processors (Art. 28, Chapter V)
// ---------------------------------------------------------------------------

export interface DataFlow {
  id: string;
  kind: "hosting" | "database" | "backups" | "email" | "ai_agent" | "api" | "external_host" | "inbound";
  name: string;
  detail: string;
  /** Usually a processor needing an Art. 28 contract (DPA). */
  processor: boolean;
  country: string | null;
  safeguard: string | null;
  processorName: string | null;
  dpa: string | null;
  notes: string | null;
  updatedAt: string | null;
}

const MAIL_PROVIDER: Record<string, string> = { gmail: "Google (Gmail / Workspace)", gmail_oauth: "Google (Gmail / Workspace)", outlook: "Microsoft 365", ses: "Amazon Web Services (SES)", sendgrid: "Twilio SendGrid", mailgun: "Mailgun", postmark: "Postmark", resend: "Resend", brevo: "Brevo", zoho: "Zoho" };

/** Where personal data goes, generated from the configuration, with the admin's notes (country, safeguard, DPA). */
export async function dataFlows(store: Store): Promise<DataFlow[]> {
  const notes = new Map((await store.db.selectFrom("data_flows").selectAll().execute()).map((r) => [String(r.id), r]));
  const region = (await store.setting<string>("privacy.hostingRegion")) || null;
  const flows: Omit<DataFlow, "country" | "safeguard" | "processorName" | "dpa" | "notes" | "updatedAt">[] = [
    { id: "hosting", kind: "hosting", name: "Wexmira server", detail: region ? `Runs in ${region}` : "Where this server runs (set privacy.hostingRegion)", processor: true },
    { id: "database", kind: "database", name: `Database (${store.engine})`, detail: describeDb(store.config), processor: store.dialect !== "sqlite" },
    { id: "backups", kind: "backups", name: "Backups", detail: `Folder ${(await store.setting<string>("privacy.backupDir")) || "backups"}; copy them off-site only to a processor you have a contract with`, processor: false },
  ];
  for (const a of await store.listMailAccounts()) flows.push({ id: `mail:${a.id}`, kind: "email", name: `Email: ${a.name}`, detail: `${MAIL_PROVIDER[a.provider] ?? a.provider} sends from ${a.fromEmail}; the provider keeps copies and logs Wexmira can't delete`, processor: true });
  flows.push({ id: "mcp:local", kind: "ai_agent", name: "AI agents over MCP (stdio)", detail: `Coding agents (Claude Code, Codex, Antigravity...) started on this machine. Data they read goes to their model provider. Current setting: ${await store.setting<string>("privacy.mcpPersonalData")}`, processor: true });
  for (const t of await store.listApiTokens()) {
    flows.push({ id: `${t.kind}:${t.id}`, kind: t.kind === "mcp" ? "ai_agent" : "api", name: `${t.kind === "mcp" ? "MCP token" : "API key"}: ${t.name}`, detail: `Role ${t.role}; personal data ${t.personalData ?? (t.kind === "mcp" ? "instance default" : "by role")}${t.surveyIds ? `; surveys ${t.surveyIds.join(", ")}` : ""}`, processor: t.kind === "mcp" });
  }
  const hosts = new Map<string, string[]>();
  for (const s of await store.listSurveys({ includeArchived: true })) {
    const { survey } = await store.getDraft(s.id);
    for (const e of externalResources(survey)) {
      const h = new URL(e.url).hostname;
      hosts.set(h, [...new Set([...(hosts.get(h) ?? []), s.id])]);
    }
  }
  for (const [h, ids] of hosts) flows.push({ id: `ext:${h}`, kind: "external_host", name: `External host ${h}`, detail: `Pictures or fonts in ${ids.join(", ")}; ${(await store.setting<boolean>("privacy.allowExternalAssets")) ? "respondent browsers contact it" : "blocked on respondent pages (privacy.allowExternalAssets is off)"}`, processor: false });
  const hook = (await store.listSettings({ group: "email" })).find((x) => x.key === "email.bounceWebhookSecret");
  if (hook?.isSet) flows.push({ id: "inbound:bounce", kind: "inbound", name: "Bounce webhook", detail: "Your email provider posts bounces and complaints to /api/hooks/bounce", processor: true });
  return flows.map((f) => {
    const n = notes.get(f.id);
    return { ...f, country: str(n?.country) ?? (f.id === "hosting" ? region : null), safeguard: str(n?.safeguard), processorName: str(n?.processor) ?? (f.kind === "email" ? f.detail.split(" sends")[0]! : null), dpa: str(n?.dpa), notes: str(n?.notes), updatedAt: str(n?.updated_at) };
  });
}

/** The admin's notes on one flow: country or region, transfer safeguard, processor name, DPA status. */
export async function annotateFlow(store: Store, id: string, p: { country?: string | null; safeguard?: string | null; processor?: string | null; dpa?: string | null; notes?: string | null }, actor = "system") {
  if (!/^[a-z_]+(:[A-Za-z0-9._-]+)?$/.test(id) || id.length > 200) throw new StoreError("Unknown data flow id");
  await store.db.deleteFrom("data_flows").where("id", "=", id).execute();
  await store.db.insertInto("data_flows").values({ id, country: p.country ?? null, safeguard: p.safeguard ?? null, processor: p.processor ?? null, dpa: p.dpa ?? null, notes: p.notes ?? null, updated_at: now(), updated_by: actor }).execute();
  await store.audit(actor, "annotate_data_flow", id, p);
  return (await dataFlows(store)).find((f) => f.id === id) ?? null;
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Sub-processor register (the processors in the data flows) as Markdown and CSV. */
export async function subprocessorRegister(store: Store) {
  const flows = (await dataFlows(store)).filter((f) => f.processor);
  const rows = flows.map((f) => [f.processorName ?? f.name, f.kind, f.detail, f.country ?? "", f.safeguard ?? "", f.dpa ?? ""]);
  const markdown = `# Sub-processor register\n\nGenerated ${new Date().toISOString().slice(0, 10)} from this Wexmira instance. Check and complete it.\n\n| Processor | Service | Detail | Country/region | Transfer safeguard | DPA |\n|---|---|---|---|---|---|\n${rows.map((r) => `| ${r.map((c) => String(c).replace(/\|/g, "/")).join(" | ")} |`).join("\n")}\n`;
  const csv = `${["processor", "service", "detail", "country", "safeguard", "dpa"].join(",")}\r\n${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;
  return { markdown, csv, processors: flows.length };
}

// ---------------------------------------------------------------------------
// Security alerts
// ---------------------------------------------------------------------------

export interface Alert {
  level: "info" | "warning" | "critical";
  kind: string;
  message: string;
  at?: string;
}

/** Signs worth a look, from the last 7 days of the audit log and the current state. */
export async function securityAlerts(store: Store, at = Date.now()): Promise<Alert[]> {
  const since = new Date(at - 7 * 24 * HOUR).toISOString();
  const day = new Date(at - 24 * HOUR).toISOString();
  const alerts: Alert[] = [];
  const entries = await store.db.selectFrom("audit_log").select(["at", "actor", "action", "target", "detail_json"]).where("at", ">=", since).where("action", "in", ["login_failed", "export_responses", "download_export", "create_user", "update_user", "update_settings", "read_personal_data", "create_api_token", "restore_database"]).execute();
  const failed = entries.filter((e) => e.action === "login_failed" && String(e.at) >= day);
  if (failed.length >= 5) alerts.push({ level: failed.length >= 20 ? "critical" : "warning", kind: "failed_logins", message: `${failed.length} failed sign-ins in the last 24 hours.` });
  for (const e of entries.filter((x) => /export/.test(String(x.action)))) {
    const rows = Number(parse<{ rows?: number }>(e.detail_json, {}).rows ?? 0);
    if (rows >= 1000) alerts.push({ level: "warning", kind: "large_export", message: `${e.actor} exported ${rows} rows of ${e.target}.`, at: String(e.at) });
  }
  for (const e of entries.filter((x) => (x.action === "create_user" || x.action === "update_user") && /"role":"admin"/.test(String(x.detail_json ?? "")))) alerts.push({ level: "warning", kind: "new_admin", message: `${e.actor} gave ${e.target} the admin role.`, at: String(e.at) });
  for (const e of entries.filter((x) => x.action === "update_settings" && /privacy\.|backup|email\.requireTls|security\./.test(String(x.target ?? "")))) alerts.push({ level: "info", kind: "privacy_settings", message: `${e.actor} changed ${e.target}.`, at: String(e.at) });
  for (const e of entries.filter((x) => x.action === "restore_database")) alerts.push({ level: "warning", kind: "restore", message: `${e.actor} restored a database backup.`, at: String(e.at) });
  const reads: Record<string, number> = {};
  for (const e of entries.filter((x) => x.action === "read_personal_data" && String(x.actor).startsWith("mcp") && String(x.at) >= day)) reads[String(e.actor)] = (reads[String(e.actor)] ?? 0) + 1;
  for (const [a, n] of Object.entries(reads)) if (n >= 50) alerts.push({ level: "warning", kind: "agent_bulk_reads", message: `${a} read personal data ${n} times in 24 hours.` });
  for (const t of await store.listApiTokens()) if (t.personalData === "full") alerts.push({ level: "info", kind: "full_pii_token", message: `${t.kind === "mcp" ? "MCP token" : "API key"} '${t.name}' sees full personal data.` });
  if ((await store.setting<string>("privacy.mcpPersonalData")) === "full") alerts.push({ level: "warning", kind: "mcp_full", message: "AI agents over MCP see full personal data (privacy.mcpPersonalData = full)." });
  for (const b of await listBreaches(store)) if (b.hoursLeft !== null && b.hoursLeft < 24) alerts.push({ level: "critical", kind: "breach_deadline", message: `Breach '${b.title}': ${b.overdue ? "the 72-hour deadline has passed" : `${b.hoursLeft} hours left to notify the authority`}.` });
  for (const r of await listSubjectRequests(store, { open: true })) if (r.daysLeft !== null && r.daysLeft <= 7) alerts.push({ level: r.overdue ? "critical" : "warning", kind: "request_deadline", message: `Privacy request ${r.id.slice(0, 8)} (${r.type}) ${r.overdue ? `is ${-r.daysLeft} days overdue` : `is due in ${r.daysLeft} days`}.` });
  return alerts;
}

// ---------------------------------------------------------------------------
// Record of processing (Art. 30) and DPIA (Art. 35)
// ---------------------------------------------------------------------------

export const TOMS = [
  "Self-hosted: data stays on servers the organisation chooses; no telemetry or calls home.",
  "Transport encryption: HTTPS required off localhost (WEXMIRA_ALLOW_HTTP to override), HSTS, Secure/HttpOnly/SameSite cookies, TLS to SMTP servers.",
  "Encryption at rest: mail credentials, secret settings and two-factor secrets with AES-256-GCM; optional encryption of special-category or all personal answers; encrypted backups.",
  "Access control: roles (viewer, editor, admin), a personal-data permission per user and token, privacy officers, optional per-survey access, two-factor sign-in (enforceable for admins), scrypt password hashes, hashed tokens, rate-limited sign-in.",
  "Pseudonymisation: random response ids, keyed-hash (HMAC-SHA256) pseudonyms in exports and for agents, anonymous collection by default.",
  "Accountability: tamper-evident (hash-chained) audit log of changes and of reads of personal data, including AI agents over MCP.",
  "Storage limitation: retention rules with a daily purge and dry run, expiring export files, rotated backups, SQLite secure delete and compaction after erasures.",
  "Data subject rights: request register with deadlines, finder across all tables, JSON/CSV/HTML copies, rectification, restriction, objection, erasure with a ledger replayed after restores, respondent self-service receipts.",
];

/** Retention described in words for a survey: its own rule or the instance default. */
async function retentionWords(store: Store, survey: Survey): Promise<string> {
  const r = survey.privacy?.retention;
  const days = r?.responsesDays ?? (await store.setting<number>("privacy.responsesDays"));
  const base = days ? `${r?.action === "anonymise" ? "Anonymised" : "Deleted"} ${days} days after submission` : "No automatic deletion set";
  return `${survey.privacy?.retentionText ? `${text(survey.privacy.retentionText, survey.defaultLanguage ?? "en")}. ` : ""}${base}${r?.legalHold ? " (legal hold: paused)" : ""}; unfinished responses after ${r?.partialsDays ?? (await store.setting<number>("privacy.partialsDays"))} days.`;
}

/** The Art. 30(1) record: one entry per survey that collects personal data (or every survey with all: true). */
export async function generateRopa(store: Store, opts: { all?: boolean } = {}) {
  const controller = {
    name: (await store.setting<string>("privacy.controllerName")) || "[organisation]",
    contact: (await store.setting<string>("privacy.controllerContact")) || null,
    dpo: (await store.setting<string>("privacy.dpoContact")) || null,
    authority: [(await store.setting<string>("privacy.authorityName")) || "", (await store.setting<string>("privacy.authorityUrl")) || ""].filter(Boolean).join(", ") || null,
  };
  const flows = await dataFlows(store);
  const entries = [];
  for (const s of await store.listSurveys({ includeArchived: true })) {
    const { survey } = await store.getDraft(s.id);
    const reasons = personalDataReasons(survey);
    if (!reasons.length && !opts.all) continue;
    const lang = survey.defaultLanguage ?? "en";
    const p = survey.privacy;
    const inv = dataInventory(survey).filter((i) => i.dataClass !== "none");
    const identified = (survey.settings?.identification ?? "anonymous") !== "anonymous";
    entries.push({
      surveyId: s.id,
      activity: text(survey.title, lang),
      status: s.status,
      purposes: (p?.purposes ?? []).map((x) => `${text(x.text, lang)}: ${LAWFUL_BASIS_LABELS[x.lawfulBasis]}`),
      controllers: (p?.controllers ?? []).map((c) => `${c.name}${c.contact ? `, ${c.contact}` : ""}${c.dpoContact ? `. DPO: ${c.dpoContact}` : ""}`),
      subjects: [`Survey respondents${p?.audience?.childrenLikely ? " (may include children)" : ""}${p?.audience?.employees ? " (employees)" : ""}`, ...(identified ? ["Contacts invited by email or personal link"] : [])],
      dataCategories: [
        ...inv.map((i) => `${i.title} (${i.dataClass})`),
        ...(identified ? ["Contact details (email, name, attributes)"] : []),
        ...(p?.consent ? ["Consent decisions"] : []),
        ...(identified && p?.collection?.ip && p.collection.ip !== "off" ? [`IP address (${p.collection.ip})`] : []),
      ],
      specialCategories: inv.filter((i) => i.dataClass === "special" || i.dataClass === "criminal").map((i) => i.questionId),
      art9Condition: p?.specialCategoryCondition ? `Art. 9(2)(${p.specialCategoryCondition.article9}): ${p.specialCategoryCondition.text}` : null,
      recipients: [...(p?.recipients ?? []), ...flows.filter((f) => f.processor && f.kind !== "inbound").map((f) => f.processorName ?? f.name)],
      transfers: [...(p?.transfers ?? []).map((t) => `${t.country}: ${t.safeguard}`), ...flows.filter((f) => f.country && f.safeguard).map((f) => `${f.name} (${f.country}): ${f.safeguard}`)],
      retention: await retentionWords(store, survey),
      notice: !!p?.notice,
      problems: privacyProblems(survey).errors.map((e) => e.message),
    });
  }
  // No instance controller set: the controllers the surveys name.
  if (!controller.contact && controller.name === "[organisation]") {
    const named = [...new Set(entries.flatMap((e) => e.controllers.map((c) => c.split(",")[0]!.split(". DPO")[0]!)))];
    if (named.length) controller.name = named.join("; ");
  }
  const md = [
    `# Record of processing activities (GDPR Art. 30)`,
    ``,
    `Controller: ${controller.name}${controller.contact ? `, ${controller.contact}` : ""}${controller.dpo ? `. DPO: ${controller.dpo}` : ""}`,
    `Supervisory authority: ${controller.authority ?? "_not set (Admin > Settings > Privacy)_"}`,
    `Generated ${new Date().toISOString().slice(0, 10)} by Wexmira from the surveys' privacy settings. A draft to check and keep up to date; not legal advice.`,
    ``,
    ...entries.flatMap((e) => [
      `## ${e.activity} (${e.surveyId})`,
      ``,
      ...(e.controllers.length ? [`- **Controller:** ${e.controllers.join("; ")}`] : []),
      `- **Purposes and lawful basis:** ${e.purposes.join("; ") || "_not set_"}`,
      `- **Categories of data subjects:** ${e.subjects.join("; ")}`,
      `- **Categories of personal data:** ${e.dataCategories.join("; ") || "_none detected_"}`,
      ...(e.specialCategories.length ? [`- **Special categories:** ${e.specialCategories.join(", ")}; condition: ${e.art9Condition ?? "_not set_"}`] : []),
      `- **Recipients:** ${e.recipients.join("; ") || "_none_"}`,
      `- **Transfers outside the EEA:** ${e.transfers.join("; ") || "_none recorded_"}`,
      `- **Retention:** ${e.retention}`,
      ...(e.problems.length ? [`- **Open problems:** ${e.problems.join(" ")}`] : []),
      ``,
    ]),
    `## Technical and organisational measures (Art. 32)`,
    ``,
    ...TOMS.map((t) => `- ${t}`),
    ``,
  ].join("\n");
  const csv = `${["survey_id", "activity", "purposes", "subjects", "data_categories", "special_categories", "recipients", "transfers", "retention"].join(",")}\r\n${entries.map((e) => [e.surveyId, e.activity, e.purposes.join("; "), e.subjects.join("; "), e.dataCategories.join("; "), e.specialCategories.join("; "), e.recipients.join("; "), e.transfers.join("; "), e.retention].map(csvCell).join(",")).join("\r\n")}\r\n`;
  return { generatedAt: new Date().toISOString(), controller, entries, toms: TOMS, markdown: md, csv };
}

/** DPIA screening (WP248 criteria) for a survey and a draft DPIA document to complete. */
export async function dpiaDraft(store: Store, surveyId: string) {
  const { survey } = await store.getDraft(surveyId);
  const counts = await store.responseCounts(surveyId);
  const contacts = Number((await store.db.selectFrom("contacts").select((eb) => eb.fn.countAll().as("n")).executeTakeFirst())?.n ?? 0);
  const mcpFull = (await store.setting<string>("privacy.mcpPersonalData")) === "full" || (await store.listApiTokens({ kind: "mcp" })).some((t) => t.personalData === "full");
  const screening = dpiaScreening(survey, { contacts, responses: Object.values(counts).reduce((a, b) => a + b, 0), mcpFullAccess: mcpFull });
  const lang = survey.defaultLanguage ?? "en";
  const inv = dataInventory(survey).filter((i) => i.dataClass !== "none");
  const p = survey.privacy;
  const md = `# Data protection impact assessment (draft): ${text(survey.title, lang)}

_Generated ${new Date().toISOString().slice(0, 10)} by Wexmira. A starting point for the organisation's DPIA (GDPR Art. 35); complete every [bracket] and have it reviewed by your DPO. Not legal advice._

## 1. Screening (WP248 criteria)

${screening.criteria.map((c) => `- [${c.met === true ? "x" : " "}] ${c.label}${c.met === null ? " _(decide)_" : ""}: ${c.why}`).join("\n")}

**${screening.met} criteria met.** ${screening.likelyNeeded ? "Two or more: a DPIA is likely required." : "Fewer than two so far: record why a DPIA is or isn't needed."}

## 2. Description of the processing

- **Purpose(s):** ${(p?.purposes ?? []).map((x) => `${text(x.text, lang)} (${LAWFUL_BASIS_LABELS[x.lawfulBasis]})`).join("; ") || "[purposes]"}
- **Data collected:** ${inv.map((i) => `${i.title} (${i.dataClass})`).join("; ") || "No personal questions detected"}${(survey.settings?.identification ?? "anonymous") !== "anonymous" ? "; linked to contact records" : "; anonymous collection"}
- **People:** [respondents, how many, how they are reached]
- **Recipients and processors:** ${(p?.recipients ?? []).join("; ") || "[hosting, email provider, AI agents over MCP, ...]"}
- **Retention:** ${await retentionWords(store, survey)}

## 3. Necessity and proportionality

- Is each personal question needed for the purpose? [ ]
- Could the survey be anonymous? [ ]
- How are people informed? ${p?.notice ? "Privacy notice on the welcome page (version " + p.notice.policyVersion + ")." : "[no notice yet]"}
- How do people exercise their rights? Request register, respondent self-service receipts${p?.selfService === false ? " (off for this survey)" : ""}.

## 4. Risks to people

| Risk | Likelihood | Severity | Notes |
|---|---|---|---|
| Unauthorised access to answers | [low/med/high] | [low/med/high] | |
| Re-identification of "anonymous" answers (free text, small groups) | [ ] | [ ] | |
| Answers sent to an AI model provider via MCP | [ ] | [ ] | MCP setting: ${await store.setting<string>("privacy.mcpPersonalData")} |
| Keeping data longer than needed | [ ] | [ ] | |
| Special-category data exposed | [ ] | [ ] | ${inv.some((i) => i.dataClass === "special") ? "applies" : "n/a"} |

## 5. Measures

${TOMS.map((t) => `- ${t}`).join("\n")}
- [organisational measures: training, access reviews, contracts]

## 6. Sign-off

- Measures approved by: [name, date]
- Residual risk accepted by: [name, date]
- DPO advice: [summary]
- Review date: [date]
`;
  return { surveyId, screening, markdown: md };
}

// ---------------------------------------------------------------------------
// Compliance checklist (what is configured and what is missing)
// ---------------------------------------------------------------------------

export interface ChecklistItem {
  id: string;
  area: string;
  label: string;
  status: "ok" | "missing" | "warn";
  detail: string;
}

export async function complianceChecklist(store: Store, env: Record<string, string | undefined> = process.env, opts: { baseUrl?: string } = {}): Promise<{ items: ChecklistItem[]; ok: number; total: number }> {
  const s = <T>(k: string) => store.setting<T>(k);
  const items: ChecklistItem[] = [];
  const add = (id: string, area: string, label: string, ok: boolean | "warn", detail: string) => items.push({ id, area, label, status: ok === "warn" ? "warn" : ok ? "ok" : "missing", detail });
  add("controller", "Organisation", "Controller named", !!(await s<string>("privacy.controllerName")), "Admin > GDPR & privacy > Settings: Organisation (controller).");
  add("contact", "Organisation", "Privacy contact or DPO", !!((await s<string>("privacy.controllerContact")) || (await s<string>("privacy.dpoContact"))), "Where people send privacy requests.");
  add("authority", "Organisation", "Supervisory authority named", !!(await s<string>("privacy.authorityName")), "People must be told they can complain to it.");
  add("region", "Organisation", "Hosting region recorded", !!(await s<string>("privacy.hostingRegion")), "Data residency for the record of processing.");
  const users = await store.listUsers();
  add("officer", "Organisation", "Privacy officer assigned", users.some((u) => u.privacyOfficer && !u.disabled) ? true : "warn", "Users > edit > Privacy officer (admins can do the work too).");
  const base = opts.baseUrl ?? (await s<string>("general.baseUrl"));
  add("https", "Security", "HTTPS base URL", base ? base.startsWith("https://") : "warn", base ? `Base URL: ${base}` : "No base URL set: fine for a local install, required for a public one.");
  add("secret", "Security", "WEXMIRA_SECRET set (encryption key)", !!(env.WEXMIRA_SECRET ?? store.secrets), "Needed for encrypted backups, mail credentials and answer encryption.");
  add("pepper", "Security", "WEXMIRA_PEPPER kept outside the database", env.WEXMIRA_PEPPER && env.WEXMIRA_PEPPER.length >= 16 ? true : "warn", "Pseudonyms and keyed hashes use a pepper; outside the DB they survive a stolen backup better.");
  add("2fa", "Security", "Admins must use two-factor sign-in", await s<boolean>("security.require2faAdmins"), "Admin > Security.");
  const admins = users.filter((u) => u.role === "admin" && !u.disabled);
  add("2fa_all", "Security", "Every admin has two-factor sign-in", admins.length > 0 && admins.every((u) => u.totpEnabled) ? true : "warn", `${admins.filter((u) => u.totpEnabled).length} of ${admins.length} admins.`);
  add("tls_mail", "Security", "TLS required to mail servers", await s<boolean>("email.requireTls"), "Admin > Email.");
  const audit = await store.verifyAuditChain();
  add("audit", "Accountability", "Audit log hash chain intact", audit.ok, audit.ok ? `${audit.checked} entries verified.` : `Changed rows: ${audit.altered.length}, broken links: ${audit.brokenLinks.length}.`);
  add("publish_check", "Surveys", "Privacy check blocks publishing", (await s<string>("privacy.publishCheck")) === "block", "Admin > GDPR & privacy > Settings.");
  add("mcp", "AI agents", "AI agents don't see full personal data", (await s<string>("privacy.mcpPersonalData")) !== "full", `Setting: ${await s<string>("privacy.mcpPersonalData")}.`);
  add("external", "Surveys", "No third-party requests from respondent pages", !(await s<boolean>("privacy.allowExternalAssets")), "Respondent pages load only from this server.");
  let missingNotice = 0;
  let noRetention = 0;
  for (const row of await store.listSurveys({ includeArchived: true })) {
    if (row.publishedVersion === null) continue;
    const { survey } = await store.getDraft(row.id);
    const reasons = personalDataReasons(survey);
    if (reasons.length && !survey.privacy?.notice) missingNotice++;
    if (reasons.length && !survey.privacy?.retention && !(await s<number>("privacy.responsesDays"))) noRetention++;
  }
  add("notices", "Surveys", "Published surveys with personal data have a notice", missingNotice === 0, missingNotice ? `${missingNotice} survey(s) without one.` : "All have one.");
  add("retention", "Retention", "A retention period applies to personal data", noRetention === 0 ? true : "warn", noRetention ? `${noRetention} survey(s) keep personal data with no deletion rule.` : "Every survey with personal data has a rule.");
  add("retention_auto", "Retention", "Retention rules run every day", await s<boolean>("privacy.retentionAuto"), "Admin > GDPR & privacy > Retention.");
  const backups = await listBackups(store);
  add("backup_encrypt", "Backups", "Backups are encrypted", backups.encryptedByDefault, backups.encryptedByDefault ? "AES-256-GCM." : "Set WEXMIRA_SECRET and privacy.backupEncrypt.");
  add("backup_recent", "Backups", "A backup in the last 7 days", backups.files.some((f) => Date.now() - Date.parse(f.createdAt) < 7 * 86_400_000) ? true : "warn", backups.files.length ? `Newest: ${backups.files[0]!.createdAt}` : "None in the backup folder (your own database backups count too).");
  const overdue = (await listSubjectRequests(store, { open: true })).filter((r) => r.overdue).length;
  add("requests", "Rights", "No overdue privacy requests", overdue === 0, overdue ? `${overdue} overdue.` : "None overdue.");
  const late = (await listBreaches(store)).filter((b) => b.overdue).length;
  add("breaches", "Breaches", "No breach past its notification deadline", late === 0, late ? `${late} past the deadline.` : "None.");
  const flows = (await dataFlows(store)).filter((f) => f.processor);
  const annotated = flows.filter((f) => f.country && (f.dpa || f.kind === "hosting"));
  add("flows", "Processors", "Processors have a country and a DPA recorded", annotated.length === flows.length ? true : "warn", `${annotated.length} of ${flows.length} recorded (Data flows tab).`);
  add("basis", "Email", "Contacts need a lawful basis on import", (await s<boolean>("privacy.requireContactBasis")) ? true : "warn", "Admin > GDPR & privacy > Settings.");
  add("telemetry", "Software", "No telemetry or calls home", true, "Wexmira sends nothing to its authors; outbound connections are only your mail server, database, webhooks you set and pictures an agent asks to import.");
  return { items, ok: items.filter((i) => i.status === "ok").length, total: items.length };
}

// ---------------------------------------------------------------------------
// Per-survey access (least privilege for larger teams)
// ---------------------------------------------------------------------------

export type SurveyAccessLevel = "view" | "edit";

/** Who may open a survey. A survey with no entries is open to every user by role; with entries only those users (and admins). */
export async function listSurveyAccess(store: Store, surveyId: string) {
  const rows = await store.db.selectFrom("survey_access as a").innerJoin("users as u", "u.id", "a.user_id").select(["a.user_id", "a.access", "a.created_at", "u.email", "u.name"]).where("a.survey_id", "=", surveyId).orderBy("u.email").execute();
  return rows.map((r) => ({ userId: String(r.user_id), email: String(r.email), name: str(r.name), access: r.access as SurveyAccessLevel, createdAt: String(r.created_at) }));
}

export async function setSurveyAccess(store: Store, surveyId: string, userId: string, access: SurveyAccessLevel | null, actor = "system") {
  await store.getSurveyRow(surveyId);
  await store.getUser(userId);
  await store.db.deleteFrom("survey_access").where("survey_id", "=", surveyId).where("user_id", "=", userId).execute();
  if (access) {
    if (access !== "view" && access !== "edit") throw new StoreError("access must be view or edit");
    await store.db.insertInto("survey_access").values({ survey_id: surveyId, user_id: userId, access, created_at: now() }).execute();
  }
  await store.audit(actor, "set_survey_access", surveyId, { userId, access });
  return listSurveyAccess(store, surveyId);
}

/**
 * The access check for one caller: (surveyId, write) => allowed. Admins see everything. Others see surveys
 * without an access list, and listed surveys only when they are on the list ("edit" to change them). Token
 * scopes (surveyIds) limit further.
 */
export async function surveyAccessChecker(store: Store, who: { user?: UserRow | null; surveyIds?: string[] | null }): Promise<(surveyId: string, write?: boolean) => boolean> {
  const scope = who.surveyIds ? new Set(who.surveyIds) : null;
  if (!who.user || who.user.role === "admin") return (id) => !scope || scope.has(id);
  const rows = await store.db.selectFrom("survey_access").select(["survey_id", "user_id", "access"]).execute();
  const restricted = new Set(rows.map((r) => String(r.survey_id)));
  const mine = new Map(rows.filter((r) => r.user_id === who.user!.id).map((r) => [String(r.survey_id), String(r.access)]));
  return (id, write) => (!scope || scope.has(id)) && (!restricted.has(id) || (mine.has(id) && (!write || mine.get(id) === "edit")));
}

/**
 * Warnings and critical alerts (request and breach deadlines, failed sign-ins...) emailed to privacy.officerEmail
 * with the default mail account; each alert at most once a day. Returns how many alerts were sent (0 when no
 * address or mail account is set, or nothing is new).
 */
export async function emailOfficerAlerts(store: Store, at = Date.now()): Promise<number> {
  const to = await store.setting<string>("privacy.officerEmail");
  if (!to) return 0;
  const accounts = await store.listMailAccounts();
  const account = accounts.find((a) => a.isDefault) ?? accounts[0];
  if (!account) return 0;
  const since = new Date(at - 24 * HOUR).toISOString();
  const fresh: Alert[] = [];
  for (const a of (await securityAlerts(store, at)).filter((x) => x.level !== "info")) {
    const key = `alert:${a.kind}:${createHash("sha256").update(a.message).digest("hex").slice(0, 16)}`;
    if (await store.db.selectFrom("audit_log").select("id").where("action", "=", "officer_alert").where("target", "=", key).where("at", ">=", since).executeTakeFirst()) continue;
    await store.audit("system", "officer_alert", key, { kind: a.kind, level: a.level });
    fresh.push(a);
  }
  if (!fresh.length) return 0;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  await store.enqueueEmail({
    accountId: account.id,
    toEmail: to,
    kind: "notification",
    subject: `Wexmira privacy alerts: ${fresh.length} need a look`,
    bodyText: `${fresh.map((a) => `- [${a.level}] ${a.message}`).join("\n")}\n\nOpen the privacy centre to act on them.`,
    bodyHtml: `<p>Privacy alerts from Wexmira:</p><ul>${fresh.map((a) => `<li><strong>${esc(a.level)}</strong>: ${esc(a.message)}</li>`).join("")}</ul><p>Open the privacy centre to act on them.</p>`,
  });
  return fresh.length;
}
