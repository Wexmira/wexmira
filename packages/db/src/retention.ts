/**
 * Storage limitation (GDPR Art. 5(1)(e)): retention rules, the daily purge with a dry run and legal holds,
 * export files that expire, and encrypted, rotated backups with a manifest.
 *
 * Rules come from the instance (Admin > GDPR & privacy > Settings) and each survey's privacy.retention, which
 * overrides them. A survey with legalHold is skipped; contacts with legal_hold are never deleted. The purge
 * log (retention_runs) stores counts only.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { personalQuestionIds, type Survey } from "@wexmira/schema";
import type { Secrets } from "./secrets.js";
import { now, StoreError, type Store } from "./store.js";
import { backupDatabase, type Backup } from "./transfer.js";
import { compactDatabase } from "./privacy.js";

type Row = Record<string, any>;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const list = (xs: Iterable<string>) => {
  const a = [...new Set(xs)];
  return a.length ? a : ["\u0000none"];
};

export interface RetentionItem {
  key: string;
  label: string;
  count: number;
  surveyId?: string;
  rule: string;
}

export interface RetentionPlan {
  at: string;
  dryRun: boolean;
  items: RetentionItem[];
  total: number;
  heldSurveys: string[];
}

interface Planned extends RetentionItem {
  run: () => Promise<void>;
}

async function g(store: Store) {
  const n = (k: string) => store.setting<number>(k);
  return {
    responsesDays: await n("privacy.responsesDays"),
    partialsDays: await n("privacy.partialsDays"),
    ipDays: await n("privacy.ipDays"),
    exportsHours: await n("privacy.exportsHours"),
    mailBodiesDays: await n("privacy.mailBodiesDays"),
    mailMetaDays: await n("privacy.mailMetaDays"),
    contactsInactiveDays: await n("privacy.contactsInactiveDays"),
    auditDays: await n("privacy.auditDays"),
    requestsYears: await n("privacy.requestsYears"),
  };
}

async function plan(store: Store, at: number): Promise<{ planned: Planned[]; held: string[] }> {
  const G = await g(store);
  const planned: Planned[] = [];
  const held: string[] = [];
  const db = store.db;
  const count = async (qb: any) => Number((await qb.select((eb: any) => eb.fn.countAll().as("n")).executeTakeFirst())?.n ?? 0);
  const heldContacts = db.selectFrom("contacts").select("id").where("legal_hold", "=", 1);
  const notHeld = (qb: any) => qb.where((eb: any) => eb.or([eb("contact_id", "is", null), eb("contact_id", "not in", heldContacts)]));

  for (const s of await store.listSurveys({ includeArchived: true })) {
    const { survey } = await store.getDraft(s.id);
    const r = survey.privacy?.retention ?? {};
    if (r.legalHold) {
      held.push(s.id);
      continue;
    }
    const days = r.responsesDays ?? (G.responsesDays || undefined);
    if (days) {
      const cutoff = iso(at - days * DAY);
      const base = () => notHeld(db.selectFrom("responses").where("survey_id", "=", s.id).where("status", "!=", "partial").where("completed_at", "<", cutoff));
      const n = await count(base());
      if (n) {
        const anonymise = r.action === "anonymise";
        planned.push({
          key: anonymise ? "responses_anonymised" : "responses_deleted",
          label: anonymise ? "Responses anonymised" : "Responses deleted",
          count: n,
          surveyId: s.id,
          rule: `${days} days after submission${r.responsesDays ? " (survey rule)" : " (instance default)"}`,
          run: async () => {
            const ids = (await base().select("id").execute()).map((x: Row) => String(x.id));
            if (anonymise) await anonymiseResponses(store, survey, ids);
            else await deleteResponses(store, ids);
          },
        });
      }
    }
    const pdays = r.partialsDays ?? (G.partialsDays || undefined);
    if (pdays) {
      const cutoff = iso(at - pdays * DAY);
      const base = () => notHeld(db.selectFrom("responses").where("survey_id", "=", s.id).where("status", "=", "partial").where("updated_at", "<", cutoff));
      const n = await count(base());
      if (n)
        planned.push({
          key: "partials_deleted",
          label: "Unfinished responses deleted",
          count: n,
          surveyId: s.id,
          rule: `${pdays} days after the last change`,
          run: async () => deleteResponses(store, (await base().select("id").execute()).map((x: Row) => String(x.id))),
        });
    }
    if (r.detachIdentityDays) {
      const cutoff = iso(at - r.detachIdentityDays * DAY);
      const base = () =>
        notHeld(db.selectFrom("responses").where("survey_id", "=", s.id).where("started_at", "<", cutoff).where((eb: any) => eb.or([eb("contact_id", "is not", null), eb("invite_id", "is not", null)])));
      const n = await count(base());
      if (n)
        planned.push({
          key: "identity_detached",
          label: "Responses unlinked from contacts",
          count: n,
          surveyId: s.id,
          rule: `${r.detachIdentityDays} days after the response started`,
          run: async () => {
            const ids = (await base().select("id").execute()).map((x: Row) => String(x.id));
            await db.updateTable("responses").set({ contact_id: null, invite_id: null, ip: null, user_agent: null }).where("id", "in", list(ids)).execute();
            await db.updateTable("consent_records").set({ contact_id: null }).where("response_id", "in", list(ids)).execute();
          },
        });
    }
  }
  const simple = async (key: string, label: string, rule: string, base: () => any, run: (b: () => any) => Promise<void>) => {
    const n = await count(base());
    if (n) planned.push({ key, label, count: n, rule, run: () => run(base) });
  };
  if (G.ipDays) {
    const cutoff = iso(at - G.ipDays * DAY);
    await simple("ip_cleared", "IP addresses and user agents cleared", `${G.ipDays} days`, () => db.selectFrom("responses").where("started_at", "<", cutoff).where((eb: any) => eb.or([eb("ip", "is not", null), eb("user_agent", "is not", null)])), async (b) => {
      const ids = (await b().select("id").execute()).map((x: Row) => String(x.id));
      await db.updateTable("responses").set({ ip: null, user_agent: null }).where("id", "in", list(ids)).execute();
    });
  }
  if (G.mailBodiesDays) {
    const cutoff = iso(at - G.mailBodiesDays * DAY);
    await simple("mail_bodies_stripped", "Text of sent emails removed", `${G.mailBodiesDays} days`, () => db.selectFrom("email_queue").where("status", "not in", ["queued", "sending"]).where("created_at", "<", cutoff).where("body_html", "!=", ""), async (b) => {
      const ids = (await b().select("id").execute()).map((x: Row) => String(x.id));
      await db.updateTable("email_queue").set({ body_html: "", body_text: null, last_error: null }).where("id", "in", list(ids)).execute();
    });
  }
  if (G.mailMetaDays) {
    const cutoff = iso(at - G.mailMetaDays * DAY);
    await simple("mail_records_deleted", "Email queue records deleted", `${G.mailMetaDays} days`, () => db.selectFrom("email_queue").where("status", "not in", ["queued", "sending"]).where("created_at", "<", cutoff), async (b) => {
      const ids = (await b().select("id").execute()).map((x: Row) => String(x.id));
      await db.deleteFrom("email_queue").where("id", "in", list(ids)).execute();
    });
  }
  if (G.exportsHours) {
    const cutoff = iso(at - G.exportsHours * 3_600_000);
    await simple("export_files_deleted", "Export files deleted", `${G.exportsHours} hours`, () => db.selectFrom("export_files").where("deleted_at", "is", null).where("created_at", "<", cutoff), async (b) => {
      for (const f of await b().selectAll().execute()) {
        try {
          if (existsSync(String(f.path))) rmSync(String(f.path), { force: true });
        } catch {
          continue;
        }
        await db.updateTable("export_files").set({ deleted_at: now() }).where("id", "=", String(f.id)).execute();
      }
    });
  }
  if (G.contactsInactiveDays) {
    const cutoff = iso(at - G.contactsInactiveDays * DAY);
    const recent = db.selectFrom("email_queue").select("contact_id").where("created_at", ">=", cutoff).where("contact_id", "is not", null);
    await simple(
      "contacts_deleted",
      "Inactive contacts deleted",
      `${G.contactsInactiveDays} days without email`,
      () => db.selectFrom("contacts").where("created_at", "<", cutoff).where((eb: any) => eb.or([eb("legal_hold", "is", null), eb("legal_hold", "=", 0)])).where("id", "not in", recent),
      async (b) => {
        for (const c of await b().select("id").execute()) await store.deleteContact(String(c.id)).catch(() => {});
      },
    );
  }
  if (G.auditDays) {
    const cutoff = iso(at - G.auditDays * DAY);
    await simple("audit_deleted", "Audit log entries deleted", `${G.auditDays} days`, () => db.selectFrom("audit_log").where("at", "<", cutoff), async () => {
      await db.deleteFrom("audit_log").where("at", "<", cutoff).execute();
    });
  }
  if (G.requestsYears) {
    const cutoff = iso(at - G.requestsYears * 365 * DAY);
    await simple("requests_deleted", "Closed privacy requests deleted", `${G.requestsYears} years after closing`, () => db.selectFrom("subject_requests").where("closed_at", "is not", null).where("closed_at", "<", cutoff), async () => {
      await db.deleteFrom("subject_requests").where("closed_at", "is not", null).where("closed_at", "<", cutoff).execute();
    });
  }
  return { planned, held };
}

/** Delete responses (quota slots given back, consent decisions kept without the link). */
async function deleteResponses(store: Store, ids: string[]) {
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    await store.db.updateTable("consent_records").set({ response_id: null, contact_id: null, subject_hash: null }).where("response_id", "in", list(chunk)).execute();
    for (const id of chunk) await store.deleteResponse(id).catch(() => {});
  }
}

/** Keep the answers that are not personal; drop contacts, invitations, IP, hidden fields, comments and personal answers. */
async function anonymiseResponses(store: Store, survey: Survey, ids: string[]) {
  const personal = personalQuestionIds(survey);
  for (const id of ids) {
    const r = await store.db.selectFrom("responses").select(["answers_json"]).where("id", "=", id).executeTakeFirst();
    if (!r) continue;
    const answers = JSON.parse(String(r.answers_json)) as Record<string, unknown>;
    for (const k of Object.keys(answers)) if (personal.has(k)) delete answers[k];
    await store.db
      .updateTable("responses")
      .set({ answers_json: JSON.stringify(answers), sealed_json: null, contact_id: null, invite_id: null, ip: null, user_agent: null, hidden_json: null, other_json: null, comments_json: null, receipt_hash: null, subject_hash: null })
      .where("id", "=", id)
      .execute();
    await store.db.updateTable("consent_records").set({ response_id: null, contact_id: null, subject_hash: null }).where("response_id", "=", id).execute();
  }
}

/** What the retention rules would do now (dryRun) or do it. at: the time to compute the cutoffs from (tests). */
export async function runRetention(store: Store, opts: { dryRun?: boolean; actor?: string; at?: Date } = {}): Promise<RetentionPlan> {
  const at = (opts.at ?? new Date()).getTime();
  const { planned, held } = await plan(store, at);
  if (!opts.dryRun) for (const p of planned) await p.run();
  const items = planned.map(({ run: _r, ...rest }) => rest);
  const total = items.reduce((a, b) => a + b.count, 0);
  await store.db.insertInto("retention_runs").values({ id: randomUUID(), at: now(), actor: opts.actor ?? "system", dry_run: opts.dryRun ? 1 : 0, counts_json: JSON.stringify(items.map((i) => ({ key: i.key, count: i.count, ...(i.surveyId ? { surveyId: i.surveyId } : {}) }))) }).execute();
  if (!opts.dryRun) {
    await store.audit(opts.actor ?? "system", "run_retention", undefined, { total, items: items.map((i) => ({ key: i.key, count: i.count, surveyId: i.surveyId })) });
    if (total) await compactDatabase(store);
  }
  return { at: iso(at), dryRun: !!opts.dryRun, items, total, heldSurveys: held };
}

export async function listRetentionRuns(store: Store, limit = 30) {
  const rows = await store.page(store.db.selectFrom("retention_runs").selectAll().orderBy("at", "desc").orderBy("id"), limit).execute();
  return rows.map((r) => ({ id: String(r.id), at: String(r.at), actor: String(r.actor), dryRun: Number(r.dry_run) === 1, counts: JSON.parse(String(r.counts_json)) as { key: string; count: number; surveyId?: string }[] }));
}

/** Legal hold on a contact: never deleted by retention rules or inactivity. */
export async function setContactHold(store: Store, contactId: string, hold: boolean, actor = "system") {
  const r = await store.db.updateTable("contacts").set({ legal_hold: hold ? 1 : 0 }).where("id", "=", contactId).executeTakeFirst();
  if (!Number(r.numUpdatedRows)) throw new StoreError(`No contact '${contactId}'`, "not_found");
  await store.audit(actor, hold ? "legal_hold_on" : "legal_hold_off", contactId);
}

// ---------------------------------------------------------------------------
// Export files (MCP export_responses / export_pdf write to disk): tracked, so they expire and erasure finds them
// ---------------------------------------------------------------------------

export async function recordExportFile(store: Store, f: { path: string; surveyId?: string | null; kind: string; rows?: number; personal?: boolean; actor?: string }) {
  await store.db
    .insertInto("export_files")
    .values({ id: randomUUID(), path: resolve(f.path), survey_id: f.surveyId ?? null, kind: f.kind, rows_count: f.rows ?? null, personal: f.personal ? 1 : 0, created_at: now(), created_by: f.actor ?? null })
    .execute();
}

export async function listExportFiles(store: Store, opts: { includeDeleted?: boolean } = {}) {
  let qb = store.db.selectFrom("export_files").selectAll();
  if (!opts.includeDeleted) qb = qb.where("deleted_at", "is", null);
  return (await qb.orderBy("created_at", "desc").execute()).map((f) => ({ id: String(f.id), path: String(f.path), surveyId: f.survey_id ? String(f.survey_id) : null, kind: String(f.kind), rows: f.rows_count === null ? null : Number(f.rows_count), personal: Number(f.personal) === 1, createdAt: String(f.created_at), createdBy: f.created_by ? String(f.created_by) : null, deletedAt: f.deleted_at ? String(f.deleted_at) : null, exists: existsSync(String(f.path)) }));
}

// ---------------------------------------------------------------------------
// Backups: encrypted (AES-256-GCM with WEXMIRA_SECRET), rotated, listed in manifest.json
// ---------------------------------------------------------------------------

export interface BackupFile {
  name: string;
  createdAt: string;
  encrypted: boolean;
  size: number;
  sha256: string;
  /** When rotation deletes it (erased data is gone from backups by then). */
  expiresAt: string;
}

const BACKUP_RE = /^wexmira-backup-[0-9TZ-]+\.json(\.enc)?$/;

function readManifest(dir: string): BackupFile[] {
  try {
    return (JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { backups: BackupFile[] }).backups ?? [];
  } catch {
    return [];
  }
}
function writeManifest(dir: string, backups: BackupFile[]) {
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ format: "wexmira-backup-manifest", backups }, null, 2));
}

/** Write a backup file (encrypted when privacy.backupEncrypt is on and WEXMIRA_SECRET is set), then rotate old ones. */
export async function writeBackupFile(store: Store, opts: { dir?: string; actor?: string; at?: Date } = {}): Promise<BackupFile & { path: string; rotated: string[] }> {
  const dir = resolve(opts.dir ?? ((await store.setting<string>("privacy.backupDir")) || "backups"));
  mkdirSync(dir, { recursive: true });
  const encrypt = (await store.setting<boolean>("privacy.backupEncrypt")) && !!store.secrets;
  const at = opts.at ?? new Date();
  const backup = await backupDatabase(store);
  const body = encrypt ? JSON.stringify({ format: "wexmira-backup-encrypted", formatVersion: 1, createdAt: backup.createdAt, data: store.secrets!.encrypt(backup) }) : JSON.stringify(backup);
  const name = `wexmira-backup-${at.toISOString().replace(/[:.]/g, "-")}.json${encrypt ? ".enc" : ""}`;
  const path = join(dir, name);
  writeFileSync(path, body);
  const days = await store.setting<number>("privacy.backupRetentionDays");
  const entry: BackupFile = { name, createdAt: at.toISOString(), encrypted: encrypt, size: Buffer.byteLength(body), sha256: createHash("sha256").update(body).digest("hex"), expiresAt: new Date(at.getTime() + days * DAY).toISOString() };
  writeManifest(dir, [...readManifest(dir).filter((b) => b.name !== name), entry]);
  const rotated = await rotateBackups(store, { dir, at });
  await store.audit(opts.actor ?? "system", "write_backup", name, { encrypted: encrypt, size: entry.size, rotated: rotated.length });
  return { ...entry, path, rotated };
}

/** Delete backup files older than privacy.backupRetentionDays (by their time in the manifest, else the file time). */
export async function rotateBackups(store: Store, opts: { dir?: string; at?: Date } = {}): Promise<string[]> {
  const dir = resolve(opts.dir ?? ((await store.setting<string>("privacy.backupDir")) || "backups"));
  if (!existsSync(dir)) return [];
  const days = await store.setting<number>("privacy.backupRetentionDays");
  const cutoff = (opts.at ?? new Date()).getTime() - days * DAY;
  const manifest = readManifest(dir);
  const known = new Map(manifest.map((b) => [b.name, b]));
  const deleted: string[] = [];
  for (const f of readdirSync(dir)) {
    if (!BACKUP_RE.test(f)) continue;
    const created = known.get(f)?.createdAt ? Date.parse(known.get(f)!.createdAt) : statSync(join(dir, f)).mtimeMs;
    if (created < cutoff) {
      rmSync(join(dir, f), { force: true });
      deleted.push(f);
    }
  }
  if (deleted.length || manifest.some((b) => !existsSync(join(dir, b.name)))) writeManifest(dir, manifest.filter((b) => !deleted.includes(b.name) && existsSync(join(dir, b.name))));
  return deleted;
}

/** Backup files in the backup folder, newest first, and when the oldest one expires. */
export async function listBackups(store: Store, opts: { dir?: string } = {}) {
  const dir = resolve(opts.dir ?? ((await store.setting<string>("privacy.backupDir")) || "backups"));
  const days = await store.setting<number>("privacy.backupRetentionDays");
  const manifest = new Map(readManifest(dir).map((b) => [b.name, b]));
  const files: BackupFile[] = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => BACKUP_RE.test(f))
        .map((f) => {
          const m = manifest.get(f);
          if (m) return m;
          const st = statSync(join(dir, f));
          return { name: f, createdAt: st.mtime.toISOString(), encrypted: f.endsWith(".enc"), size: st.size, sha256: "", expiresAt: new Date(st.mtimeMs + days * DAY).toISOString() };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    : [];
  const oldest = files[files.length - 1];
  return { dir, retentionDays: days, encryptedByDefault: (await store.setting<boolean>("privacy.backupEncrypt")) && !!store.secrets, files, erasedGoneFromBackupsBy: oldest ? oldest.expiresAt : null };
}

/** Read a backup file or text: plain wexmira-backup JSON, or the encrypted wrapper (needs the same WEXMIRA_SECRET). */
export function readBackup(content: string | Buffer | object, secrets?: Secrets): Backup {
  const obj = typeof content === "object" && !Buffer.isBuffer(content) ? content : JSON.parse(content.toString());
  if ((obj as { format?: string }).format === "wexmira-backup-encrypted") {
    if (!secrets) throw new StoreError("This backup is encrypted: set the same WEXMIRA_SECRET it was made with");
    try {
      return secrets.decrypt<Backup>((obj as { data: string }).data);
    } catch {
      throw new StoreError("Could not decrypt the backup: WEXMIRA_SECRET differs from the one it was made with");
    }
  }
  return obj as Backup;
}

export function backupPath(dir: string, name: string): string {
  if (!BACKUP_RE.test(basename(name)) || basename(name) !== name) throw new StoreError("Unknown backup file");
  return join(resolve(dir), name);
}

/** The daily job: retention purge (privacy.retentionAuto) and a backup (privacy.backupAuto) at most once a day. */
export async function dailyPrivacyJob(store: Store, at = new Date()): Promise<{ retention: RetentionPlan | null; backup: string | null }> {
  const last = await store.page(store.db.selectFrom("retention_runs").select("at").where("dry_run", "=", 0).where("actor", "=", "retention-job").orderBy("at", "desc"), 1).executeTakeFirst();
  let retention: RetentionPlan | null = null;
  if ((await store.setting<boolean>("privacy.retentionAuto")) && (!last || at.getTime() - Date.parse(String(last.at)) >= DAY - 60_000)) retention = await runRetention(store, { actor: "retention-job", at });
  let backup: string | null = null;
  if (await store.setting<boolean>("privacy.backupAuto")) {
    const { files } = await listBackups(store);
    if (!files.length || at.getTime() - Date.parse(files[0]!.createdAt) >= DAY - 60_000) backup = (await writeBackupFile(store, { actor: "backup-job", at })).name;
  }
  return { retention, backup };
}

