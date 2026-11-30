/**
 * Wexmira storage on SQLite (node:sqlite, no native build step).
 * One Store per process; every method is synchronous and short. The API
 * server, the MCP server and the email worker all go through this class,
 * so rules such as "never email a suppressed address" live in one place.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { run as runSurvey, validateSurvey, type ResponseInput, type Survey } from "@wexmira/schema";
import { MIGRATIONS } from "./migrations.js";
import type { Secrets } from "./secrets.js";

export type SurveyStatus = "draft" | "open" | "closed" | "archived";
export type ResponseStatus = "partial" | "complete" | "screenout" | "quota_full";

export interface SurveyRow {
  id: string;
  title: string;
  status: SurveyStatus;
  revision: number;
  publishedVersion: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredResponse {
  id: string;
  surveyId: string;
  version: number;
  status: ResponseStatus;
  answers: Record<string, unknown>;
  otherText: Record<string, string>;
  comments: Record<string, string>;
  /** Quiz score, randomisation seed, page timings, time-out. */
  meta: { quiz?: { score: number; maxScore: number; percent: number; passed?: boolean }; seed?: string; timings?: Record<string, number>; timedOut?: string };
  hidden: Record<string, string>;
  variables: Record<string, unknown>;
  quotas: string[];
  ending: string | null;
  language: string | null;
  contactId: string | null;
  inviteId: string | null;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface QueueRow {
  id: string;
  campaignId: string | null;
  accountId: string | null;
  contactId: string | null;
  toEmail: string;
  kind: string;
  token: string;
  subject: string;
  bodyHtml: string;
  bodyText: string | null;
  status: string;
  attempts: number;
  nextAttemptAt: string;
  lastError: string | null;
}

export class StoreError extends Error {
  constructor(
    message: string,
    public code: "not_found" | "conflict" | "invalid" | "closed" = "invalid",
    public details?: unknown,
  ) {
    super(message);
  }
}

type Row = Record<string, unknown>;
const now = () => new Date().toISOString();
const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
const parse = <T>(v: unknown, fallback: T): T => (typeof v === "string" ? (JSON.parse(v) as T) : fallback);
const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "survey";

export class Store {
  readonly db: DatabaseSync;

  constructor(
    path = ":memory:",
    private secrets?: Secrets,
  ) {
    if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    const done = new Set(this.db.prepare("SELECT id FROM schema_migrations").all().map((r) => Number((r as Row).id)));
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      this.tx(() => {
        this.db.exec(m.sql);
        this.db.prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)").run(m.id, now());
      });
    }
  }

  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  audit(actor: string, action: string, target?: string, detail?: unknown): void {
    this.db.prepare("INSERT INTO audit_log (at, actor, action, target, detail_json) VALUES (?, ?, ?, ?, ?)").run(now(), actor, action, target ?? null, json(detail));
  }

  // -------------------------------------------------------------------------
  // Surveys
  // -------------------------------------------------------------------------

  private surveyRow(r: Row): SurveyRow {
    return {
      id: String(r.id),
      title: String(r.title),
      status: r.status as SurveyStatus,
      revision: Number(r.revision),
      publishedVersion: r.published_version === null ? null : Number(r.published_version),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  private titleOf(s: Survey): string {
    return typeof s.title === "string" ? s.title : (Object.values(s.title)[0] ?? "Untitled");
  }

  /** Store a new draft. The survey must already be valid (validateSurvey). */
  createSurvey(survey: Survey): SurveyRow {
    let id = survey.id ?? slug(this.titleOf(survey));
    if (this.db.prepare("SELECT 1 FROM surveys WHERE id = ?").get(id)) {
      if (survey.id) throw new StoreError(`Survey id '${id}' already exists`, "conflict");
      id = `${id}-${randomBytes(3).toString("hex")}`;
    }
    const doc = { ...survey, id };
    const t = now();
    this.db.prepare("INSERT INTO surveys (id, title, draft_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(id, this.titleOf(doc), JSON.stringify(doc), t, t);
    return this.getSurveyRow(id);
  }

  getSurveyRow(id: string): SurveyRow {
    const r = this.db.prepare("SELECT * FROM surveys WHERE id = ?").get(id) as Row | undefined;
    if (!r) throw new StoreError(`No survey '${id}'`, "not_found");
    return this.surveyRow(r);
  }

  getDraft(id: string): { row: SurveyRow; survey: Survey } {
    const r = this.db.prepare("SELECT * FROM surveys WHERE id = ?").get(id) as Row | undefined;
    if (!r) throw new StoreError(`No survey '${id}'`, "not_found");
    return { row: this.surveyRow(r), survey: JSON.parse(String(r.draft_json)) as Survey };
  }

  listSurveys(opts: { status?: SurveyStatus } = {}): SurveyRow[] {
    const rows = opts.status
      ? this.db.prepare("SELECT * FROM surveys WHERE status = ? ORDER BY updated_at DESC").all(opts.status)
      : this.db.prepare("SELECT * FROM surveys WHERE status != 'archived' ORDER BY updated_at DESC").all();
    return rows.map((r) => this.surveyRow(r as Row));
  }

  /**
   * Replace the draft. Pass expectedRevision (from getDraft) so two editors,
   * e.g. an agent and the builder UI, cannot silently overwrite each other.
   */
  saveDraft(id: string, survey: Survey, expectedRevision?: number): SurveyRow {
    const row = this.getSurveyRow(id);
    if (expectedRevision !== undefined && expectedRevision !== row.revision) {
      throw new StoreError(`Survey '${id}' changed (revision ${row.revision}, you had ${expectedRevision}). Reload and retry.`, "conflict");
    }
    const doc = { ...survey, id };
    this.db.prepare("UPDATE surveys SET draft_json = ?, title = ?, revision = revision + 1, updated_at = ? WHERE id = ?").run(JSON.stringify(doc), this.titleOf(doc), now(), id);
    return this.getSurveyRow(id);
  }

  /** Freeze the draft as a new version and open the survey for responses. */
  publish(id: string, note?: string): { version: number; warnings: { path: string; message: string }[] } {
    return this.tx(() => {
      const { row, survey } = this.getDraft(id);
      const check = validateSurvey(survey);
      if (!check.ok) throw new StoreError("The draft has errors; fix them before publishing", "invalid", check.errors);
      const version = (row.publishedVersion ?? 0) + 1;
      this.db.prepare("INSERT INTO survey_versions (survey_id, version, survey_json, published_at, note) VALUES (?, ?, ?, ?, ?)").run(id, version, JSON.stringify(survey), now(), note ?? null);
      this.db.prepare("UPDATE surveys SET published_version = ?, status = 'open', updated_at = ? WHERE id = ?").run(version, now(), id);
      return { version, warnings: check.warnings };
    });
  }

  getPublished(id: string, version?: number): { version: number; survey: Survey } {
    const row = this.getSurveyRow(id);
    const v = version ?? row.publishedVersion;
    if (v === null || v === undefined) throw new StoreError(`Survey '${id}' is not published yet`, "not_found");
    const r = this.db.prepare("SELECT survey_json FROM survey_versions WHERE survey_id = ? AND version = ?").get(id, v) as Row | undefined;
    if (!r) throw new StoreError(`Survey '${id}' has no version ${v}`, "not_found");
    return { version: v, survey: JSON.parse(String(r.survey_json)) as Survey };
  }

  listVersions(id: string): { version: number; publishedAt: string; note: string | null }[] {
    return this.db
      .prepare("SELECT version, published_at, note FROM survey_versions WHERE survey_id = ? ORDER BY version")
      .all(id)
      .map((r) => ({ version: Number((r as Row).version), publishedAt: String((r as Row).published_at), note: ((r as Row).note as string) ?? null }));
  }

  setStatus(id: string, status: SurveyStatus): SurveyRow {
    this.getSurveyRow(id);
    this.db.prepare("UPDATE surveys SET status = ?, updated_at = ? WHERE id = ?").run(status, now(), id);
    return this.getSurveyRow(id);
  }

  // -------------------------------------------------------------------------
  // Responses
  // -------------------------------------------------------------------------

  quotaCounts(surveyId: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.db.prepare("SELECT quota_id, count FROM quota_counts WHERE survey_id = ?").all(surveyId)) out[String((r as Row).quota_id)] = Number((r as Row).count);
    return out;
  }

  /**
   * Accept a response (new or continuing a partial one). The engine replays
   * the answers against the published version, so branching, required
   * answers and quotas are enforced on the server, not only in the browser.
   */
  submitResponse(
    surveyId: string,
    input: ResponseInput,
    opts: { responseId?: string; contactId?: string; inviteId?: string; testMode?: boolean } = {},
  ): { response: StoredResponse | null; issues: { questionId: string; message: string }[] } {
    return this.tx(() => {
      const row = this.getSurveyRow(surveyId);
      if (row.status !== "open" && !opts.testMode) throw new StoreError(`Survey '${surveyId}' is ${row.status}`, "closed");
      const existing = opts.responseId ? this.getResponse(opts.responseId) : null;
      if (existing && existing.status !== "partial") throw new StoreError("This response is already complete", "conflict");
      const { version, survey } = this.getPublished(surveyId, existing?.version);
      const finished = input.finished !== false;
      const result = runSurvey(survey, { ...input, quotaCounts: this.quotaCounts(surveyId) }, finished);
      if (finished && !result.finished) return { response: existing, issues: result.issues };

      // Store what the engine accepted: no answers to unseen or read-only questions, defaults applied.
      const answers = result.answers;
      const meta = {
        ...(result.quiz ? { quiz: { score: result.quiz.score, maxScore: result.quiz.maxScore, percent: result.quiz.percent, ...(result.quiz.passed !== undefined ? { passed: result.quiz.passed } : {}) } } : {}),
        ...(input.seed ? { seed: input.seed } : {}),
        ...(input.timings ? { timings: input.timings } : {}),
        ...(result.timedOut ? { timedOut: result.timedOut } : {}),
      };
      const comments = Object.fromEntries(Object.entries(input.comments ?? {}).filter(([id]) => !result.unreachable.includes(id)));
      const status: ResponseStatus = !result.finished
        ? "partial"
        : result.quotaFull
          ? "quota_full"
          : survey.endings?.find((e) => e.id === result.ending)?.kind === "screenout"
            ? "screenout"
            : "complete";
      const t = now();
      const id = existing?.id ?? randomUUID();
      const values = [
        status,
        JSON.stringify(answers),
        json(input.otherText),
        json(Object.keys(comments).length ? comments : undefined),
        json(meta),
        json(input.hidden),
        json(result.variables),
        json(result.quotas),
        result.ending,
        input.language ?? null,
        t,
        status === "partial" ? null : t,
      ];
      if (existing) {
        this.db
          .prepare("UPDATE responses SET status=?, answers_json=?, other_json=?, comments_json=?, meta_json=?, hidden_json=?, variables_json=?, quotas_json=?, ending=?, language=?, updated_at=?, completed_at=? WHERE id=?")
          .run(...values, id);
      } else {
        this.db
          .prepare(
            "INSERT INTO responses (status, answers_json, other_json, comments_json, meta_json, hidden_json, variables_json, quotas_json, ending, language, updated_at, completed_at, id, survey_id, version, contact_id, invite_id, started_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          )
          .run(...values, id, surveyId, version, opts.contactId ?? null, opts.inviteId ?? null, t);
      }
      if (status === "complete") {
        for (const q of result.quotas) {
          this.db.prepare("INSERT INTO quota_counts (survey_id, quota_id, count) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET count = count + 1").run(surveyId, q);
        }
      }
      if (opts.inviteId && status !== "partial") this.db.prepare("UPDATE email_queue SET responded_at = ? WHERE token = ?").run(t, opts.inviteId);
      return { response: this.getResponse(id)!, issues: [] };
    });
  }

  private responseRow(r: Row): StoredResponse {
    return {
      id: String(r.id),
      surveyId: String(r.survey_id),
      version: Number(r.version),
      status: r.status as ResponseStatus,
      answers: parse(r.answers_json, {}),
      otherText: parse(r.other_json, {}),
      comments: parse(r.comments_json, {}),
      meta: parse(r.meta_json, {}),
      hidden: parse(r.hidden_json, {}),
      variables: parse(r.variables_json, {}),
      quotas: parse(r.quotas_json, []),
      ending: (r.ending as string) ?? null,
      language: (r.language as string) ?? null,
      contactId: (r.contact_id as string) ?? null,
      inviteId: (r.invite_id as string) ?? null,
      startedAt: String(r.started_at),
      updatedAt: String(r.updated_at),
      completedAt: (r.completed_at as string) ?? null,
    };
  }

  getResponse(id: string): StoredResponse | null {
    const r = this.db.prepare("SELECT * FROM responses WHERE id = ?").get(id) as Row | undefined;
    return r ? this.responseRow(r) : null;
  }

  listResponses(surveyId: string, opts: { status?: ResponseStatus[]; since?: string; limit?: number; offset?: number } = {}): StoredResponse[] {
    const where = ["survey_id = ?"];
    const params: (string | number)[] = [surveyId];
    if (opts.status?.length) {
      where.push(`status IN (${opts.status.map(() => "?").join(",")})`);
      params.push(...opts.status);
    }
    if (opts.since) {
      where.push("updated_at >= ?");
      params.push(opts.since);
    }
    params.push(opts.limit ?? 1_000_000, opts.offset ?? 0);
    return this.db
      .prepare(`SELECT * FROM responses WHERE ${where.join(" AND ")} ORDER BY started_at LIMIT ? OFFSET ?`)
      .all(...params)
      .map((r) => this.responseRow(r as Row));
  }

  responseCounts(surveyId: string): Record<ResponseStatus, number> {
    const out: Record<ResponseStatus, number> = { partial: 0, complete: 0, screenout: 0, quota_full: 0 };
    for (const r of this.db.prepare("SELECT status, COUNT(*) AS n FROM responses WHERE survey_id = ? GROUP BY status").all(surveyId)) {
      out[(r as Row).status as ResponseStatus] = Number((r as Row).n);
    }
    return out;
  }

  /** GDPR erasure: delete one response and give back its quota slot. */
  deleteResponse(id: string): void {
    this.tx(() => {
      const r = this.getResponse(id);
      if (!r) throw new StoreError(`No response '${id}'`, "not_found");
      if (r.status === "complete") {
        for (const q of r.quotas) this.db.prepare("UPDATE quota_counts SET count = MAX(count - 1, 0) WHERE survey_id = ? AND quota_id = ?").run(r.surveyId, q);
      }
      this.db.prepare("DELETE FROM responses WHERE id = ?").run(id);
    });
  }

  // -------------------------------------------------------------------------
  // Contacts, lists, suppressions
  // -------------------------------------------------------------------------

  upsertContact(c: { email: string; name?: string; attributes?: Record<string, string>; consentSource?: string; consentAt?: string }): string {
    const email = c.email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new StoreError(`Invalid email '${email}'`);
    const found = this.db.prepare("SELECT id FROM contacts WHERE email = ?").get(email) as Row | undefined;
    if (found) {
      this.db
        .prepare("UPDATE contacts SET name = COALESCE(?, name), attributes_json = COALESCE(?, attributes_json), consent_source = COALESCE(?, consent_source), consent_at = COALESCE(?, consent_at) WHERE id = ?")
        .run(c.name ?? null, json(c.attributes), c.consentSource ?? null, c.consentAt ?? null, String(found.id));
      return String(found.id);
    }
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO contacts (id, email, name, attributes_json, consent_source, consent_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, email, c.name ?? null, json(c.attributes), c.consentSource ?? null, c.consentAt ?? null, now());
    return id;
  }

  getContact(id: string): { id: string; email: string; name: string | null; attributes: Record<string, string> } | null {
    const r = this.db.prepare("SELECT * FROM contacts WHERE id = ?").get(id) as Row | undefined;
    return r ? { id: String(r.id), email: String(r.email), name: (r.name as string) ?? null, attributes: parse(r.attributes_json, {}) } : null;
  }

  createList(name: string): string {
    const id = randomUUID();
    this.db.prepare("INSERT INTO lists (id, name, created_at) VALUES (?, ?, ?)").run(id, name, now());
    return id;
  }

  addToList(listId: string, contactIds: string[]): void {
    this.tx(() => {
      for (const c of contactIds) this.db.prepare("INSERT OR IGNORE INTO list_members (list_id, contact_id) VALUES (?, ?)").run(listId, c);
    });
  }

  suppress(email: string, reason: "unsubscribe" | "bounce" | "complaint" | "manual", detail?: string): void {
    this.tx(() => {
      this.db.prepare("INSERT INTO suppressions (email, reason, detail, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").run(email.trim(), reason, detail ?? null, now());
      this.db.prepare("UPDATE email_queue SET status = 'suppressed' WHERE to_email = ? COLLATE NOCASE AND status = 'queued'").run(email.trim());
    });
  }

  isSuppressed(email: string): boolean {
    return this.db.prepare("SELECT 1 FROM suppressions WHERE email = ?").get(email.trim()) !== undefined;
  }

  listSuppressions(): { email: string; reason: string; createdAt: string }[] {
    return this.db
      .prepare("SELECT email, reason, created_at FROM suppressions ORDER BY created_at DESC")
      .all()
      .map((r) => ({ email: String((r as Row).email), reason: String((r as Row).reason), createdAt: String((r as Row).created_at) }));
  }

  // -------------------------------------------------------------------------
  // Mail accounts (the user's own SMTP / provider)
  // -------------------------------------------------------------------------

  private requireSecrets(): Secrets {
    if (!this.secrets) throw new StoreError("Set WEXMIRA_SECRET to store mail credentials");
    return this.secrets;
  }

  addMailAccount(a: { name: string; provider: string; fromEmail: string; fromName?: string; replyTo?: string; config: unknown; ratePerMinute?: number; dailyLimit?: number; isDefault?: boolean }): string {
    const id = randomUUID();
    const enc = this.requireSecrets().encrypt(a.config);
    this.tx(() => {
      if (a.isDefault) this.db.exec("UPDATE mail_accounts SET is_default = 0");
      this.db
        .prepare("INSERT INTO mail_accounts (id, name, provider, from_email, from_name, reply_to, config_enc, rate_per_minute, daily_limit, is_default, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, a.name, a.provider, a.fromEmail, a.fromName ?? null, a.replyTo ?? null, enc, a.ratePerMinute ?? 20, a.dailyLimit ?? null, a.isDefault ? 1 : 0, now());
    });
    return id;
  }

  /** Accounts without credentials: safe to show to agents and in the UI. */
  listMailAccounts(): { id: string; name: string; provider: string; fromEmail: string; ratePerMinute: number; dailyLimit: number | null; isDefault: boolean; verifiedAt: string | null }[] {
    return this.db
      .prepare("SELECT * FROM mail_accounts ORDER BY created_at")
      .all()
      .map((r) => {
        const x = r as Row;
        return {
          id: String(x.id),
          name: String(x.name),
          provider: String(x.provider),
          fromEmail: String(x.from_email),
          ratePerMinute: Number(x.rate_per_minute),
          dailyLimit: x.daily_limit === null ? null : Number(x.daily_limit),
          isDefault: Number(x.is_default) === 1,
          verifiedAt: (x.verified_at as string) ?? null,
        };
      });
  }

  /** Full account with decrypted config. Only the mail worker should call this. */
  getMailAccountSecret(id: string): { id: string; provider: string; fromEmail: string; fromName: string | null; replyTo: string | null; ratePerMinute: number; dailyLimit: number | null; config: Record<string, unknown> } {
    const r = this.db.prepare("SELECT * FROM mail_accounts WHERE id = ?").get(id) as Row | undefined;
    if (!r) throw new StoreError(`No mail account '${id}'`, "not_found");
    return {
      id,
      provider: String(r.provider),
      fromEmail: String(r.from_email),
      fromName: (r.from_name as string) ?? null,
      replyTo: (r.reply_to as string) ?? null,
      ratePerMinute: Number(r.rate_per_minute),
      dailyLimit: r.daily_limit === null ? null : Number(r.daily_limit),
      config: this.requireSecrets().decrypt(String(r.config_enc)),
    };
  }

  markMailAccountVerified(id: string): void {
    this.db.prepare("UPDATE mail_accounts SET verified_at = ? WHERE id = ?").run(now(), id);
  }

  // -------------------------------------------------------------------------
  // Campaigns and the email queue
  // -------------------------------------------------------------------------

  createCampaign(c: { surveyId: string; listId: string; accountId: string; subject: string; bodyHtml: string; bodyText?: string; sendAt?: string; reminders?: { afterDays: number; subject?: string }[] }): string {
    this.getSurveyRow(c.surveyId);
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO campaigns (id, survey_id, list_id, account_id, subject, body_html, body_text, reminders_json, send_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(id, c.surveyId, c.listId, c.accountId, c.subject, c.bodyHtml, c.bodyText ?? null, json(c.reminders), c.sendAt ?? null, now());
    return id;
  }

  /**
   * Put one invitation per list member on the queue. Suppressed addresses and
   * contacts already queued for this campaign are skipped. Templates are
   * rendered later by the mail package; the queue stores them as written.
   */
  enqueueCampaign(campaignId: string): { queued: number; skippedSuppressed: number; skippedDuplicate: number } {
    return this.tx(() => {
      const c = this.db.prepare("SELECT * FROM campaigns WHERE id = ?").get(campaignId) as Row | undefined;
      if (!c) throw new StoreError(`No campaign '${campaignId}'`, "not_found");
      const members = this.db
        .prepare("SELECT c.id, c.email FROM list_members m JOIN contacts c ON c.id = m.contact_id WHERE m.list_id = ?")
        .all(String(c.list_id)) as Row[];
      let queued = 0;
      let skippedSuppressed = 0;
      let skippedDuplicate = 0;
      const at = (c.send_at as string) ?? now();
      for (const m of members) {
        if (this.isSuppressed(String(m.email))) {
          skippedSuppressed++;
          continue;
        }
        if (this.db.prepare("SELECT 1 FROM email_queue WHERE campaign_id = ? AND contact_id = ? AND kind = 'invite'").get(campaignId, String(m.id))) {
          skippedDuplicate++;
          continue;
        }
        this.enqueueEmail({
          campaignId,
          accountId: String(c.account_id),
          contactId: String(m.id),
          toEmail: String(m.email),
          kind: "invite",
          subject: String(c.subject),
          bodyHtml: String(c.body_html),
          bodyText: (c.body_text as string) ?? undefined,
          sendAt: at,
        });
        queued++;
      }
      this.db.prepare("UPDATE campaigns SET status = ? WHERE id = ?").run(c.send_at ? "scheduled" : "sending", campaignId);
      return { queued, skippedSuppressed, skippedDuplicate };
    });
  }

  enqueueEmail(e: { campaignId?: string; accountId?: string; contactId?: string; toEmail: string; kind?: "invite" | "reminder" | "test" | "notification"; subject: string; bodyHtml: string; bodyText?: string; sendAt?: string }): { id: string; token: string } {
    const id = randomUUID();
    const token = randomBytes(18).toString("base64url");
    const status = e.kind !== "test" && this.isSuppressed(e.toEmail) ? "suppressed" : "queued";
    this.db
      .prepare("INSERT INTO email_queue (id, campaign_id, account_id, contact_id, to_email, kind, token, subject, body_html, body_text, status, next_attempt_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, e.campaignId ?? null, e.accountId ?? null, e.contactId ?? null, e.toEmail, e.kind ?? "invite", token, e.subject, e.bodyHtml, e.bodyText ?? null, status, e.sendAt ?? now(), now());
    return { id, token };
  }

  private queueRow(r: Row): QueueRow {
    return {
      id: String(r.id),
      campaignId: (r.campaign_id as string) ?? null,
      accountId: (r.account_id as string) ?? null,
      contactId: (r.contact_id as string) ?? null,
      toEmail: String(r.to_email),
      kind: String(r.kind),
      token: String(r.token),
      subject: String(r.subject),
      bodyHtml: String(r.body_html),
      bodyText: (r.body_text as string) ?? null,
      status: String(r.status),
      attempts: Number(r.attempts),
      nextAttemptAt: String(r.next_attempt_at),
      lastError: (r.last_error as string) ?? null,
    };
  }

  /** Claim up to `limit` due emails for one worker; they stay locked for lockSeconds. */
  claimDue(limit: number, lockSeconds = 120, at = new Date()): QueueRow[] {
    return this.tx(() => {
      const iso = at.toISOString();
      const rows = this.db
        .prepare(
          "SELECT q.* FROM email_queue q LEFT JOIN campaigns c ON c.id = q.campaign_id WHERE q.status IN ('queued','sending') AND q.next_attempt_at <= ? AND (q.locked_until IS NULL OR q.locked_until <= ?) AND (c.status IS NULL OR c.status NOT IN ('paused','cancelled')) ORDER BY q.next_attempt_at LIMIT ?",
        )
        .all(iso, iso, limit) as Row[];
      const until = new Date(at.getTime() + lockSeconds * 1000).toISOString();
      for (const r of rows) this.db.prepare("UPDATE email_queue SET status = 'sending', locked_until = ?, attempts = attempts + 1 WHERE id = ?").run(until, String(r.id));
      return rows.map((r) => this.queueRow({ ...r, status: "sending", attempts: Number(r.attempts) + 1 }));
    });
  }

  markSent(id: string, providerMessageId?: string): void {
    this.db.prepare("UPDATE email_queue SET status = 'sent', sent_at = ?, provider_message_id = ?, locked_until = NULL, last_error = NULL WHERE id = ?").run(now(), providerMessageId ?? null, id);
  }

  /** Retry with exponential backoff (1, 4, 16, 64 min...) until maxAttempts, then failed. */
  markFailed(id: string, error: string, opts: { permanent?: boolean; maxAttempts?: number } = {}): void {
    const r = this.db.prepare("SELECT attempts FROM email_queue WHERE id = ?").get(id) as Row | undefined;
    if (!r) return;
    const attempts = Number(r.attempts);
    if (opts.permanent || attempts >= (opts.maxAttempts ?? 5)) {
      this.db.prepare("UPDATE email_queue SET status = 'failed', last_error = ?, locked_until = NULL WHERE id = ?").run(error.slice(0, 2000), id);
      return;
    }
    const next = new Date(Date.now() + 60_000 * 4 ** (attempts - 1)).toISOString();
    this.db.prepare("UPDATE email_queue SET status = 'queued', last_error = ?, next_attempt_at = ?, locked_until = NULL WHERE id = ?").run(error.slice(0, 2000), next, id);
  }

  findByToken(token: string): QueueRow | null {
    const r = this.db.prepare("SELECT * FROM email_queue WHERE token = ?").get(token) as Row | undefined;
    return r ? this.queueRow(r) : null;
  }

  /** Emails sent by an account since a time (for per-minute and daily limits). */
  sentSince(accountId: string, sinceIso: string): number {
    return Number((this.db.prepare("SELECT COUNT(*) AS n FROM email_queue WHERE account_id = ? AND sent_at >= ?").get(accountId, sinceIso) as Row).n);
  }

  queueStats(campaignId?: string): Record<string, number> {
    const rows = campaignId
      ? this.db.prepare("SELECT status, COUNT(*) AS n FROM email_queue WHERE campaign_id = ? GROUP BY status").all(campaignId)
      : this.db.prepare("SELECT status, COUNT(*) AS n FROM email_queue GROUP BY status").all();
    const out: Record<string, number> = {};
    for (const r of rows) out[String((r as Row).status)] = Number((r as Row).n);
    if (campaignId) out.responded = Number((this.db.prepare("SELECT COUNT(*) AS n FROM email_queue WHERE campaign_id = ? AND responded_at IS NOT NULL").get(campaignId) as Row).n);
    return out;
  }

  listQueue(opts: { campaignId?: string; status?: string; limit?: number } = {}): QueueRow[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (opts.campaignId) {
      where.push("campaign_id = ?");
      params.push(opts.campaignId);
    }
    if (opts.status) {
      where.push("status = ?");
      params.push(opts.status);
    }
    params.push(opts.limit ?? 100);
    return this.db
      .prepare(`SELECT * FROM email_queue ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`)
      .all(...params)
      .map((r) => this.queueRow(r as Row));
  }

  setCampaignStatus(campaignId: string, status: "paused" | "sending" | "cancelled" | "done"): void {
    this.tx(() => {
      this.db.prepare("UPDATE campaigns SET status = ? WHERE id = ?").run(status, campaignId);
      if (status === "cancelled") this.db.prepare("UPDATE email_queue SET status = 'cancelled' WHERE campaign_id = ? AND status = 'queued'").run(campaignId);
    });
  }

  /**
   * Queue reminders for invitees who have not responded, are not suppressed
   * and whose invite was sent at least afterDays ago.
   */
  enqueueReminders(campaignId: string, afterDays: number, subject?: string): number {
    return this.tx(() => {
      const c = this.db.prepare("SELECT * FROM campaigns WHERE id = ?").get(campaignId) as Row | undefined;
      if (!c) throw new StoreError(`No campaign '${campaignId}'`, "not_found");
      const cutoff = new Date(Date.now() - afterDays * 86_400_000).toISOString();
      const rows = this.db
        .prepare("SELECT * FROM email_queue WHERE campaign_id = ? AND kind = 'invite' AND status = 'sent' AND responded_at IS NULL AND sent_at <= ?")
        .all(campaignId, cutoff) as Row[];
      let n = 0;
      for (const r of rows) {
        if (this.isSuppressed(String(r.to_email))) continue;
        const already = this.db.prepare("SELECT COUNT(*) AS n FROM email_queue WHERE campaign_id = ? AND contact_id = ? AND kind = 'reminder' AND created_at >= ?").get(campaignId, r.contact_id as string, cutoff) as Row;
        if (Number(already.n) > 0) continue;
        this.enqueueEmail({
          campaignId,
          accountId: String(c.account_id),
          contactId: (r.contact_id as string) ?? undefined,
          toEmail: String(r.to_email),
          kind: "reminder",
          subject: subject ?? `Reminder: ${String(c.subject)}`,
          bodyHtml: String(c.body_html),
          bodyText: (c.body_text as string) ?? undefined,
        });
        n++;
      }
      return n;
    });
  }
}
