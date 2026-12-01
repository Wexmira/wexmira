/**
 * Wexmira storage. One Store per process, on SQLite (node:sqlite, the
 * default), PostgreSQL, CockroachDB, MySQL, MariaDB or SQL Server through
 * Kysely (see config.ts for connection URLs). Every method is async.
 * The API server, the MCP server and the email worker all go through this
 * class, so rules such as "never email a suppressed address" live in one place.
 *
 * Methods that other methods call inside a transaction take an optional last
 * argument `q` (the transaction). Callers outside this file leave it out.
 */
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { sql, type Kysely, type SelectQueryBuilder, type Transaction } from "kysely";
import { compareSurveys, run as runSurvey, sameSurvey, validateSurvey, type ResponseInput, type Survey, type SurveyDiff } from "@wexmira/schema";
import { parseDbUrl, type DbConfig, type DialectName, type EngineName } from "./config.js";
import { openKysely } from "./dialects.js";
import { columnTypes, MIGRATIONS, splitSql } from "./migrations.js";
import type { Secrets } from "./secrets.js";
import { checkSetting, envName, fromEnv, SETTING_BY_KEY, SETTINGS, type SettingGroup, type SettingView } from "./settings.js";
import { ImageError, inspectImage, mediaFileName } from "./media.js";

export type SurveyStatus = "draft" | "open" | "closed" | "archived";
export type ResponseStatus = "partial" | "complete" | "screenout" | "quota_full";

export interface SurveyRow {
  id: string;
  title: string;
  status: SurveyStatus;
  revision: number;
  /** The live version respondents get (null = never published). With status "draft" the survey is unpublished. */
  publishedVersion: number | null;
  createdAt: string;
  updatedAt: string;
  /** Last explicit "Save draft" (every edit is saved anyway; this marks a checkpoint with an optional note). */
  draftSavedAt: string | null;
  draftSavedRevision: number | null;
  draftNote: string | null;
}

export interface VersionRow {
  version: number;
  publishedAt: string;
  note: string | null;
  publishedBy: string | null;
  /** "draft" (published from the draft) or "v2" (re-published copy of version 2). */
  source: string | null;
  live: boolean;
  responses: number;
}

export interface SurveyEvent {
  at: string;
  actor: string;
  action: "publish" | "switch" | "restore" | "unpublish" | "save_draft";
  version: number | null;
  fromVersion: number | null;
  note: string | null;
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
  meta: { quiz?: { score: number; maxScore: number; percent: number; passed?: boolean }; seed?: string; timings?: Record<string, number>; timedOut?: string; skipped?: string[] };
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
  createdAt: string;
  sentAt: string | null;
  respondedAt: string | null;
}

export interface CampaignRow {
  id: string;
  surveyId: string;
  listId: string | null;
  accountId: string | null;
  subject: string;
  bodyHtml: string;
  bodyText: string | null;
  status: string;
  sendAt: string | null;
}

/** Collection rules from the survey's settings. Read from the draft, so a change applies at once without re-publishing. */
export interface CollectionRules {
  closeAt: string | null;
  responseLimit: number | null;
  identification: "anonymous" | "optional" | "required";
  oneResponsePerPerson: boolean;
  savePartial: boolean;
}

export interface CollectionStatus extends CollectionRules {
  status: SurveyStatus;
  accepting: boolean;
  /** Why new responses are refused: not published, closed, archived, past the close date, or the limit reached. */
  reason: string | null;
  completes: number;
}

/** An invitation token: from an email (email_queue) or a personal link handed out another way (survey_links). */
export interface Invite {
  token: string;
  kind: "email" | "link";
  surveyId: string | null;
  contactId: string | null;
  respondedAt: string | null;
}

export class StoreError extends Error {
  constructor(
    message: string,
    public code: "not_found" | "conflict" | "invalid" | "closed" | "forbidden" = "invalid",
    public details?: unknown,
  ) {
    super(message);
  }
}

export type UserRole = "admin" | "editor" | "viewer";
export const USER_ROLES: UserRole[] = ["admin", "editor", "viewer"];

export interface UserRow {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  disabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

/** A read-only link to a saved dashboard. */
export interface DashboardShareRow {
  id: string;
  surveyId: string;
  dashboardId: string;
  label: string | null;
  /** First characters of the token, to recognise it. */
  prefix: string | null;
  createdAt: string;
  createdBy: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  lastViewedAt: string | null;
  views: number;
}

export interface ApiTokenRow {
  id: string;
  name: string;
  /** api = HTTP API (Authorization: Bearer), mcp = the /mcp endpoint for coding agents. */
  kind: "api" | "mcp";
  role: UserRole;
  /** First characters of the token, to recognise it. */
  prefix: string | null;
  createdAt: string;
  createdBy: string | null;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface AdminOverview {
  surveys: { total: number; draft: number; open: number; closed: number; archived: number };
  versions: number;
  responses: { total: number; partial: number; complete: number; screenout: number; quota_full: number; last7Days: number; last30Days: number; perDay: { day: string; n: number }[] };
  emails: Record<string, number>;
  contacts: number;
  suppressions: number;
  users: number;
  mailAccounts: number;
  tokens: number;
  topSurveys: { id: string; title: string; status: string; completes: number }[];
}

type Row = Record<string, unknown>;
/** The database or an open transaction. */
type Q = Kysely<any> | Transaction<any>;

// Strictly increasing timestamps, so rows written in the same millisecond keep their order on every engine.
let lastMs = 0;
const now = () => {
  lastMs = Math.max(Date.now(), lastMs + 1);
  return new Date(lastMs).toISOString();
};
const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
const parse = <T>(v: unknown, fallback: T): T => (typeof v === "string" ? (JSON.parse(v) as T) : fallback);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "survey";

/** Length limits: emails per RFC 5321, names fit varchar(255), long passwords would only cost scrypt time. */
export type MediaSource = "upload" | "url" | "path" | "base64";

/** A picture in the media library (without its bytes). url is where respondents' browsers load it. */
export interface MediaRow {
  id: string;
  name: string;
  url: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  alt: string | null;
  sha256: string;
  surveyId: string | null;
  source: string;
  sourceUrl: string | null;
  createdAt: string;
  createdBy: string | null;
}

/** A saved theme (data: a survey theme) or design template (data: theme, welcome, endings, closedPage). */
export interface SavedThemeRow {
  id: string;
  kind: "theme" | "template";
  name: string;
  description: string | null;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
}

const MEDIA_COLS = ["id", "name", "mime", "size", "width", "height", "alt", "sha256", "survey_id", "source", "source_url", "created_at", "created_by"] as const;

export const USER_LIMITS = { email: 254, name: 200, password: 256 } as const;
/** Survey titles longer than this are refused (question texts have no limit beyond the request size). */
export const MAX_SURVEY_TITLE = 1000;

/** "<title> (copy)", shortening the title (never mid surrogate pair) so the copy still fits MAX_SURVEY_TITLE. */
export const copyTitle = (title: string): string => {
  const suffix = " (copy)";
  let base = title;
  if (base.length + suffix.length > MAX_SURVEY_TITLE) {
    base = base.slice(0, MAX_SURVEY_TITLE - suffix.length - 1);
    if (/[\uD800-\uDBFF]$/.test(base)) base = base.slice(0, -1);
    base = `${base.trimEnd()}…`;
  }
  return base + suffix;
};

const normEmail = (e: string, strict = true) => {
  const email = e.trim().toLowerCase();
  if (strict && (email.length > USER_LIMITS.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) throw new StoreError(`Invalid email '${e.slice(0, 80)}'`);
  return email;
};
const normName = (n: string | null | undefined) => {
  const name = n?.trim() || null;
  if (name && name.length > USER_LIMITS.name) throw new StoreError(`Names can have at most ${USER_LIMITS.name} characters`);
  return name;
};

// Passwords: scrypt (N=16384, r=8, p=1) with a random salt, stored as scrypt$N$r$p$salt$hash.
const scryptAsync = (pw: string, salt: Buffer, n: number, r: number, p: number) =>
  new Promise<Buffer>((ok, fail) => scrypt(pw.normalize("NFKC"), salt, 32, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (e, key) => (e ? fail(e) : ok(key))));
async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$16384$8$1$${salt.toString("base64")}$${(await scryptAsync(pw, salt, 16384, 8, 1)).toString("base64")}`;
}
async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [kind, n, r, p, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = await scryptAsync(pw, Buffer.from(salt, "base64"), Number(n), Number(r), Number(p));
  return got.length === want.length && timingSafeEqual(got, want);
}
const DUMMY_HASH = "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

const SURVEY_COLS = ["id", "title", "status", "revision", "published_version", "created_at", "updated_at", "draft_saved_at", "draft_saved_revision", "draft_note"] as const;

export class Store {
  private constructor(
    readonly db: Kysely<any>,
    readonly config: DbConfig,
    private secrets?: Secrets,
  ) {}

  /** Open (and migrate) a database: a DbConfig, a connection URL or an SQLite path. */
  static async open(target: DbConfig | string = ":memory:", secrets?: Secrets): Promise<Store> {
    const config = typeof target === "string" ? parseDbUrl(target) : target;
    const store = new Store(await openKysely(config), config, secrets);
    try {
      await store.migrate();
    } catch (e) {
      await store.close();
      throw e;
    }
    return store;
  }

  get dialect(): DialectName {
    return this.config.dialect;
  }

  get engine(): EngineName {
    return this.config.engine;
  }

  async close(): Promise<void> {
    await this.db.destroy();
  }

  /** Connection check: the engine and its server version. */
  async ping(): Promise<{ engine: EngineName; version: string }> {
    const query = { sqlite: sql`select sqlite_version() as v`, postgres: sql`select version() as v`, mysql: sql`select version() as v`, mssql: sql`select @@version as v` }[this.dialect];
    const r = await query.execute(this.db);
    return { engine: this.engine, version: String((r.rows[0] as Row).v).split("\n")[0]!.trim() };
  }

  /** Applied migration ids. */
  async migrations(): Promise<number[]> {
    return (await this.db.selectFrom("schema_migrations").select("id").orderBy("id").execute()).map((r) => Number(r.id));
  }

  private async migrate(): Promise<void> {
    const T = columnTypes(this.dialect);
    const tables = await this.db.introspection.getTables();
    if (!tables.some((t) => t.name === "schema_migrations")) {
      await this.db.schema
        .createTable("schema_migrations")
        .addColumn("id", T.int, (c) => c.primaryKey())
        .addColumn("applied_at", T.short, (c) => c.notNull())
        .execute();
    }
    const done = new Set(await this.migrations());
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      // DDL is transactional on SQLite, PostgreSQL and SQL Server; MySQL commits each statement.
      await this.tx(async (q) => {
        if (this.dialect === "sqlite" && m.sqlite) for (const s of splitSql(m.sqlite)) await sql.raw(s).execute(q);
        else await m.up(q, this.dialect);
        await q.insertInto("schema_migrations").values({ id: m.id, applied_at: now() }).execute();
      });
    }
  }

  tx<T>(fn: (q: Transaction<any>) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(fn);
  }

  /** LIMIT/OFFSET on every engine (SQL Server uses OFFSET ... FETCH and needs an ORDER BY). */
  private page<S extends SelectQueryBuilder<any, any, any>>(qb: S, limit: number, offset = 0): S {
    if (this.dialect === "mssql") return qb.offset(offset).fetch(limit) as S;
    return (offset ? qb.limit(limit).offset(offset) : qb.limit(limit)) as S;
  }

  /** Case-insensitive email match. Contacts and suppressions use case-insensitive indexes on every engine. */
  private emailIs(col: string, email: string) {
    return this.dialect === "postgres" ? sql<boolean>`lower(${sql.ref(col)}) = ${email.trim().toLowerCase()}` : sql<boolean>`${sql.ref(col)} = ${email.trim()}`;
  }

  async audit(actor: string, action: string, target?: string, detail?: unknown, q: Q = this.db): Promise<void> {
    await q.insertInto("audit_log").values({ at: now(), actor, action, target: target ?? null, detail_json: json(detail) }).execute();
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
      draftSavedAt: str(r.draft_saved_at),
      draftSavedRevision: r.draft_saved_revision === null || r.draft_saved_revision === undefined ? null : Number(r.draft_saved_revision),
      draftNote: str(r.draft_note),
    };
  }

  private titleOf(s: Survey): string {
    const title = typeof s.title === "string" ? s.title : (Object.values(s.title)[0] ?? "Untitled");
    if (title.length > MAX_SURVEY_TITLE) throw new StoreError(`Survey titles can have at most ${MAX_SURVEY_TITLE} characters`);
    return title;
  }

  /** Store a new draft. The survey must already be valid (validateSurvey). */
  async createSurvey(survey: Survey): Promise<SurveyRow> {
    let id = survey.id ?? slug(this.titleOf(survey));
    if (await this.db.selectFrom("surveys").select("id").where("id", "=", id).executeTakeFirst()) {
      if (survey.id) throw new StoreError(`Survey id '${id}' already exists`, "conflict");
      id = `${id}-${randomBytes(3).toString("hex")}`;
    }
    const doc = { ...survey, id };
    const t = now();
    await this.db.insertInto("surveys").values({ id, title: this.titleOf(doc), draft_json: JSON.stringify(doc), created_at: t, updated_at: t }).execute();
    return this.getSurveyRow(id);
  }

  async getSurveyRow(id: string, q: Q = this.db): Promise<SurveyRow> {
    const r = await q.selectFrom("surveys").select(SURVEY_COLS).where("id", "=", id).executeTakeFirst();
    if (!r) throw new StoreError(`No survey '${id}'`, "not_found");
    return this.surveyRow(r);
  }

  async getDraft(id: string, q: Q = this.db): Promise<{ row: SurveyRow; survey: Survey }> {
    const r = await q.selectFrom("surveys").selectAll().where("id", "=", id).executeTakeFirst();
    if (!r) throw new StoreError(`No survey '${id}'`, "not_found");
    return { row: this.surveyRow(r), survey: JSON.parse(String(r.draft_json)) as Survey };
  }

  /** Surveys, newest first. Archived ones only with status "archived" or includeArchived. */
  async listSurveys(opts: { status?: SurveyStatus; includeArchived?: boolean } = {}): Promise<SurveyRow[]> {
    const rows = await this.db
      .selectFrom("surveys")
      .select(SURVEY_COLS)
      .$call((b) => (opts.status ? b.where("status", "=", opts.status) : opts.includeArchived ? b : b.where("status", "!=", "archived")))
      .orderBy("updated_at", "desc")
      .execute();
    return rows.map((r) => this.surveyRow(r));
  }

  /**
   * Replace the draft. Pass expectedRevision (from getDraft) so two editors,
   * e.g. an agent and the builder UI, cannot silently overwrite each other.
   */
  async saveDraft(id: string, survey: Survey, expectedRevision?: number): Promise<SurveyRow> {
    const row = await this.getSurveyRow(id);
    if (expectedRevision !== undefined && expectedRevision !== row.revision) {
      throw new StoreError(`Survey '${id}' changed (revision ${row.revision}, you had ${expectedRevision}). Reload and retry.`, "conflict");
    }
    const doc = { ...survey, id };
    const r = await this.db
      .updateTable("surveys")
      .set({ draft_json: JSON.stringify(doc), title: this.titleOf(doc), revision: sql`revision + 1`, updated_at: now() })
      .where("id", "=", id)
      .where("revision", "=", row.revision)
      .executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) throw new StoreError(`Survey '${id}' changed while saving. Reload and retry.`, "conflict");
    return this.getSurveyRow(id);
  }

  /**
   * Freeze the draft as a new immutable version (always the highest number + 1, also after switching back to
   * an older one), make it live and open the survey for responses. The draft stays as it is for further edits.
   */
  async publish(id: string, note?: string, actor = "system"): Promise<{ version: number; previous: number | null; unchanged: boolean; warnings: { path: string; message: string }[] }> {
    return this.tx(async (q) => {
      const { row, survey } = await this.getDraft(id, q);
      const check = validateSurvey(survey);
      if (!check.ok) throw new StoreError("The draft has errors; fix them before publishing", "invalid", check.errors);
      const version = (await this.latestVersion(id, q)) + 1;
      const live = row.publishedVersion !== null ? await this.getPublished(id, row.publishedVersion, q).catch(() => null) : null;
      const t = now();
      await q.insertInto("survey_versions").values({ survey_id: id, version, survey_json: JSON.stringify(survey), published_at: t, note: note ?? null, published_by: actor, source: "draft" }).execute();
      await q.updateTable("surveys").set({ published_version: version, status: "open", updated_at: t }).where("id", "=", id).execute();
      await this.event(q, id, actor, "publish", version, row.publishedVersion, note);
      return { version, previous: row.publishedVersion, unchanged: !!live && sameSurvey(live.survey, survey), warnings: check.warnings };
    });
  }

  /** The highest version number (0 when never published). */
  async latestVersion(id: string, q: Q = this.db): Promise<number> {
    const r = await q.selectFrom("survey_versions").select((eb) => eb.fn.max("version").as("v")).where("survey_id", "=", id).executeTakeFirst();
    return r?.v === null || r?.v === undefined ? 0 : Number(r.v);
  }

  private async event(q: Q, surveyId: string, actor: string, action: SurveyEvent["action"], version: number | null, fromVersion: number | null, note?: string | null): Promise<void> {
    await q
      .insertInto("survey_events")
      .values({ id: randomUUID(), survey_id: surveyId, at: now(), actor, action, version, from_version: fromVersion, note: note ?? null })
      .execute();
  }

  /** What happened to the survey's versions, newest first: publishes, live switches, restores into the draft, unpublishes, draft saves. */
  async surveyEvents(id: string, limit = 200): Promise<SurveyEvent[]> {
    await this.getSurveyRow(id);
    const rows = await this.page(this.db.selectFrom("survey_events").selectAll().where("survey_id", "=", id).orderBy("at", "desc").orderBy("id"), limit).execute();
    return rows.map((r) => ({
      at: String(r.at),
      actor: String(r.actor),
      action: r.action as SurveyEvent["action"],
      version: r.version === null ? null : Number(r.version),
      fromVersion: r.from_version === null ? null : Number(r.from_version),
      note: str(r.note),
    }));
  }

  /**
   * Make an older (or newer) published version live again. Respondents get it from now on; responses already
   * given keep pointing at the version they answered, and partial responses continue on their own version.
   * An unpublished survey is opened again.
   */
  async setLiveVersion(id: string, version: number, actor = "system", note?: string): Promise<SurveyRow> {
    return this.tx(async (q) => {
      const row = await this.getSurveyRow(id, q);
      await this.getPublished(id, version, q); // must exist
      if (row.status === "archived") throw new StoreError(`Survey '${id}' is archived; set its status to open or closed first, then make a version live`, "conflict");
      if (row.publishedVersion === version && row.status === "closed") throw new StoreError(`Version ${version} is already the current version, but the survey is closed; open it to take responses again`, "conflict");
      if (row.publishedVersion === version && row.status !== "draft") throw new StoreError(`Version ${version} is already live`, "conflict");
      const status = row.status === "draft" ? "open" : row.status;
      await q.updateTable("surveys").set({ published_version: version, status, updated_at: now() }).where("id", "=", id).execute();
      await this.event(q, id, actor, "switch", version, row.publishedVersion, note);
      return this.getSurveyRow(id, q);
    });
  }

  /** Copy a published version into the draft (the draft's current content is replaced; publish it to make it a new version). */
  async restoreToDraft(id: string, version: number, actor = "system", expectedRevision?: number): Promise<SurveyRow> {
    return this.tx(async (q) => {
      const row = await this.getSurveyRow(id, q);
      if (expectedRevision !== undefined && expectedRevision !== row.revision) throw new StoreError(`Survey '${id}' changed (revision ${row.revision}, you had ${expectedRevision}). Reload and retry.`, "conflict");
      const { survey } = await this.getPublished(id, version, q);
      const doc = { ...survey, id };
      await q
        .updateTable("surveys")
        .set({ draft_json: JSON.stringify(doc), title: this.titleOf(doc), revision: sql`revision + 1`, updated_at: now() })
        .where("id", "=", id)
        .where("revision", "=", row.revision)
        .execute();
      await this.event(q, id, actor, "restore", version, null, `draft revision ${row.revision} replaced by version ${version}`);
      return this.getSurveyRow(id, q);
    });
  }

  /** Take the survey offline: respondents can't open it, versions and responses stay; publish or switch a version to bring it back. */
  async unpublish(id: string, actor = "system", note?: string): Promise<SurveyRow> {
    return this.tx(async (q) => {
      const row = await this.getSurveyRow(id, q);
      if (row.publishedVersion === null) throw new StoreError(`Survey '${id}' is not published`, "conflict");
      if (row.status === "draft") throw new StoreError(`Survey '${id}' is already unpublished`, "conflict");
      await q.updateTable("surveys").set({ status: "draft", updated_at: now() }).where("id", "=", id).execute();
      await this.event(q, id, actor, "unpublish", row.publishedVersion, null, note);
      return this.getSurveyRow(id, q);
    });
  }

  /**
   * "Save draft": every edit is already stored, so this records a checkpoint (time, revision, note). With a
   * survey it first replaces the draft, like replace_survey.
   */
  async saveDraftCheckpoint(id: string, opts: { survey?: Survey; note?: string; expectedRevision?: number; actor?: string } = {}): Promise<SurveyRow> {
    if (opts.survey) await this.saveDraft(id, opts.survey, opts.expectedRevision);
    return this.tx(async (q) => {
      const row = await this.getSurveyRow(id, q);
      if (!opts.survey && opts.expectedRevision !== undefined && opts.expectedRevision !== row.revision) throw new StoreError(`Survey '${id}' changed (revision ${row.revision}, you had ${opts.expectedRevision}). Reload and retry.`, "conflict");
      await q.updateTable("surveys").set({ draft_saved_at: now(), draft_saved_revision: row.revision, draft_note: opts.note ?? null }).where("id", "=", id).execute();
      await this.event(q, id, opts.actor ?? "system", "save_draft", null, null, opts.note ? `revision ${row.revision}: ${opts.note}` : `revision ${row.revision}`);
      return this.getSurveyRow(id, q);
    });
  }

  /** Whether the draft differs from the live version, and how (null when never published). */
  async draftChanges(id: string): Promise<SurveyDiff | null> {
    const { row, survey } = await this.getDraft(id);
    if (row.publishedVersion === null) return null;
    const live = await this.getPublished(id, row.publishedVersion);
    return compareSurveys(live.survey, survey);
  }

  /** Compare two versions; a or b may be "draft" or "live". */
  async compareVersions(id: string, a: number | "draft" | "live", b: number | "draft" | "live"): Promise<SurveyDiff & { from: number | "draft"; to: number | "draft" }> {
    if ((a === "live" || b === "live") && (await this.getSurveyRow(id)).publishedVersion === null) {
      throw new StoreError(`Nothing published yet: publish survey '${id}' first, then compare its draft with the live version`, "conflict");
    }
    const load = async (v: number | "draft" | "live") => {
      if (v === "draft") return { label: "draft" as const, survey: (await this.getDraft(id)).survey };
      const p = await this.getPublished(id, v === "live" ? undefined : v);
      return { label: p.version, survey: p.survey };
    };
    const [A, B] = [await load(a), await load(b)];
    return { from: A.label, to: B.label, ...compareSurveys(A.survey, B.survey) };
  }

  async getPublished(id: string, version?: number, q: Q = this.db): Promise<{ version: number; survey: Survey }> {
    const row = await this.getSurveyRow(id, q);
    const v = version ?? row.publishedVersion;
    if (v === null || v === undefined) throw new StoreError(`Survey '${id}' is not published yet`, "not_found");
    const r = await q.selectFrom("survey_versions").select("survey_json").where("survey_id", "=", id).where("version", "=", v).executeTakeFirst();
    if (!r) throw new StoreError(`Survey '${id}' has no version ${v}`, "not_found");
    return { version: v, survey: JSON.parse(String(r.survey_json)) as Survey };
  }

  /** Published versions, oldest first, with who published them, which one is live and how many responses each has. */
  async listVersions(id: string): Promise<VersionRow[]> {
    const row = await this.getSurveyRow(id).catch(() => null);
    if (!row) return [];
    const rows = await this.db.selectFrom("survey_versions").select(["version", "published_at", "note", "published_by", "source"]).where("survey_id", "=", id).orderBy("version").execute();
    const counts = await this.responseCountsByVersion(id);
    return rows.map((r) => ({
      version: Number(r.version),
      publishedAt: String(r.published_at),
      note: str(r.note),
      publishedBy: str(r.published_by),
      source: str(r.source),
      live: row.publishedVersion === Number(r.version) && row.status !== "draft",
      responses: counts[Number(r.version)] ?? 0,
    }));
  }

  /** Responses (any status) per version. */
  async responseCountsByVersion(id: string): Promise<Record<number, number>> {
    const rows = await this.db.selectFrom("responses").select((eb) => ["version", eb.fn.countAll().as("n")]).where("survey_id", "=", id).groupBy("version").execute();
    return Object.fromEntries(rows.map((r) => [Number(r.version), Number(r.n)]));
  }

  async setStatus(id: string, status: SurveyStatus): Promise<SurveyRow> {
    await this.getSurveyRow(id);
    await this.db.updateTable("surveys").set({ status, updated_at: now() }).where("id", "=", id).execute();
    return this.getSurveyRow(id);
  }

  /** A new draft with the same content (not its versions or responses), titled "<title> (copy)" unless a title is given. */
  async duplicateSurvey(id: string, opts: { newId?: string; title?: string | Record<string, string> } = {}): Promise<SurveyRow> {
    const { survey } = await this.getDraft(id);
    const title = opts.title ?? (typeof survey.title === "string" ? copyTitle(survey.title) : Object.fromEntries(Object.entries(survey.title).map(([k, v]) => [k, copyTitle(v)])));
    const { id: _old, ...rest } = survey;
    return this.createSurvey({ ...rest, title, ...(opts.newId ? { id: opts.newId } : {}) } as Survey);
  }

  /** Delete a survey with its versions, responses, quota counts, campaigns and their queued emails. */
  async deleteSurvey(id: string): Promise<{ responses: number }> {
    return this.tx(async (q) => {
      await this.getSurveyRow(id, q);
      const n = await q.selectFrom("responses").select((eb) => eb.fn.countAll().as("n")).where("survey_id", "=", id).executeTakeFirst();
      const campaigns = q.selectFrom("campaigns").select("id").where("survey_id", "=", id);
      await q.deleteFrom("email_queue").where("campaign_id", "in", campaigns).execute();
      await q.deleteFrom("campaigns").where("survey_id", "=", id).execute();
      await q.deleteFrom("quota_counts").where("survey_id", "=", id).execute();
      await q.deleteFrom("survey_links").where("survey_id", "=", id).execute();
      await q.deleteFrom("responses").where("survey_id", "=", id).execute();
      await q.deleteFrom("survey_versions").where("survey_id", "=", id).execute();
      await q.deleteFrom("survey_events").where("survey_id", "=", id).execute();
      await q.deleteFrom("dashboard_shares").where("survey_id", "=", id).execute();
      await q.deleteFrom("surveys").where("id", "=", id).execute();
      return { responses: Number(n?.n ?? 0) };
    });
  }

  // -------------------------------------------------------------------------
  // Responses
  // -------------------------------------------------------------------------

  async quotaCounts(surveyId: string, q: Q = this.db): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const r of await q.selectFrom("quota_counts").select(["quota_id", "count"]).where("survey_id", "=", surveyId).execute()) out[String(r.quota_id)] = Number(r.count);
    return out;
  }

  private async bumpQuota(q: Q, surveyId: string, quotaId: string): Promise<void> {
    const values = { survey_id: surveyId, quota_id: quotaId, count: 1 };
    const plusOne = sql`${sql.ref("quota_counts.count")} + 1`;
    if (this.dialect === "mysql") {
      await q.insertInto("quota_counts").values(values).onDuplicateKeyUpdate({ count: sql`${sql.ref("count")} + 1` }).execute();
    } else if (this.dialect === "mssql") {
      const r = await q.updateTable("quota_counts").set({ count: sql`${sql.ref("count")} + 1` }).where("survey_id", "=", surveyId).where("quota_id", "=", quotaId).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) await q.insertInto("quota_counts").values(values).execute();
    } else {
      await q.insertInto("quota_counts").values(values).onConflict((oc) => oc.columns(["survey_id", "quota_id"]).doUpdateSet({ count: plusOne })).execute();
    }
  }

  /**
   * Accept a response (new or continuing a partial one). The engine replays
   * the answers against the published version, so branching, required
   * answers and quotas are enforced on the server, not only in the browser.
   */
  async submitResponse(
    surveyId: string,
    input: ResponseInput,
    opts: { responseId?: string; contactId?: string; inviteId?: string; testMode?: boolean } = {},
  ): Promise<{ response: StoredResponse | null; issues: { questionId: string; message: string }[] }> {
    return this.tx(async (q) => {
      const row = await this.getSurveyRow(surveyId, q);
      if (row.status !== "open" && !opts.testMode) throw new StoreError(`Survey '${surveyId}' is ${row.status}`, "closed");
      const existing = opts.responseId ? await this.getResponse(UUID.test(opts.responseId) ? opts.responseId.toLowerCase() : opts.responseId, q) : null;
      if (existing && existing.surveyId !== surveyId) throw new StoreError("This response belongs to another survey", "conflict");
      if (existing && existing.status !== "partial") throw new StoreError("This response is already complete", "conflict");
      const rules = await this.collectionRules(surveyId, q);
      if (!opts.testMode) {
        // Someone who already started may finish after the limit is reached, but not after the close date.
        if (rules.closeAt && Date.now() >= Date.parse(rules.closeAt)) throw new StoreError(`This survey closed on ${rules.closeAt}`, "closed");
        if (!existing && rules.responseLimit !== null && (await this.responseCounts(surveyId, q)).complete >= rules.responseLimit) throw new StoreError("This survey has all the responses it needs", "closed");
        if (rules.identification === "required" && !opts.inviteId) throw new StoreError("This survey needs your personal invitation link", "forbidden");
        if (rules.oneResponsePerPerson && opts.inviteId && (await this.findInvite(opts.inviteId, q))?.respondedAt) throw new StoreError("You have already answered this survey", "conflict");
      }
      // Anonymous surveys keep no link from a response to the contact or invitation (the invitation is still marked as answered).
      const identify = rules.identification !== "anonymous";
      const { version, survey } = await this.getPublished(surveyId, existing?.version, q);
      const finished = input.finished !== false;
      const result = runSurvey(survey, { ...input, quotaCounts: await this.quotaCounts(surveyId, q) }, finished);
      if (finished && !result.finished) return { response: existing, issues: result.issues };

      // Store what the engine accepted: no answers to unseen or read-only questions, defaults applied.
      const meta = {
        ...(result.quiz ? { quiz: { score: result.quiz.score, maxScore: result.quiz.maxScore, percent: result.quiz.percent, ...(result.quiz.passed !== undefined ? { passed: result.quiz.passed } : {}) } } : {}),
        ...(input.seed ? { seed: input.seed } : {}),
        ...(input.timings ? { timings: input.timings } : {}),
        ...(result.timedOut ? { timedOut: result.timedOut } : {}),
        ...(result.skipped.length ? { skipped: result.skipped } : {}),
      };
      const comments = Object.fromEntries(Object.entries(input.comments ?? {}).filter(([id]) => !result.unreachable.includes(id)));
      // A partial save (finished: false) stays partial even when the remaining questions are optional and the engine could already end.
      const status: ResponseStatus = !finished || !result.finished
        ? "partial"
        : result.quotaFull
          ? "quota_full"
          : survey.endings?.find((e) => e.id === result.ending)?.kind === "screenout"
            ? "screenout"
            : "complete";
      const t = now();
      // A client-chosen UUID is used for the first save, so a repeated POST (double-click on Submit) finds the same response.
      const id = existing?.id ?? (opts.responseId && UUID.test(opts.responseId) ? opts.responseId.toLowerCase() : randomUUID());
      const values = {
        status,
        answers_json: JSON.stringify(result.answers),
        other_json: json(input.otherText),
        comments_json: json(Object.keys(comments).length ? comments : undefined),
        meta_json: json(meta),
        hidden_json: json(input.hidden),
        variables_json: json(result.variables),
        quotas_json: json(result.quotas),
        ending: result.ending ?? null,
        language: input.language ?? null,
        updated_at: t,
        completed_at: status === "partial" ? null : t,
      };
      if (existing) {
        await q.updateTable("responses").set(values).where("id", "=", id).execute();
      } else {
        try {
          await q
            .insertInto("responses")
            .values({ ...values, id, survey_id: surveyId, version, contact_id: identify ? (opts.contactId ?? null) : null, invite_id: identify ? (opts.inviteId ?? null) : null, started_at: t })
            .execute();
        } catch (e) {
          // Two identical first saves racing on a database server: the second one loses on the primary key.
          if (await this.getResponse(id).catch(() => null)) throw new StoreError("This response was already saved", "conflict");
          throw e;
        }
      }
      if (status === "complete") for (const quota of result.quotas) await this.bumpQuota(q, surveyId, quota);
      if (opts.inviteId && status !== "partial") {
        await q.updateTable("email_queue").set({ responded_at: t }).where("token", "=", opts.inviteId).where("responded_at", "is", null).execute();
        await q.updateTable("survey_links").set({ responded_at: t }).where("token", "=", opts.inviteId).where("responded_at", "is", null).execute();
      }
      return { response: (await this.getResponse(id, q))!, issues: [] };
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
      ending: str(r.ending),
      language: str(r.language),
      contactId: str(r.contact_id),
      inviteId: str(r.invite_id),
      startedAt: String(r.started_at),
      updatedAt: String(r.updated_at),
      completedAt: str(r.completed_at),
    };
  }

  async getResponse(id: string, q: Q = this.db): Promise<StoredResponse | null> {
    const r = await q.selectFrom("responses").selectAll().where("id", "=", id).executeTakeFirst();
    return r ? this.responseRow(r) : null;
  }

  /** Responses in start order. since/until filter on the last change (updated_at), until is exclusive. */
  async listResponses(surveyId: string, opts: { status?: ResponseStatus[]; since?: string; until?: string; limit?: number; offset?: number; versions?: number[] } = {}): Promise<StoredResponse[]> {
    let qb = this.db.selectFrom("responses").selectAll().where("survey_id", "=", surveyId);
    if (opts.status?.length) qb = qb.where("status", "in", opts.status);
    if (opts.versions?.length) qb = qb.where("version", "in", opts.versions);
    if (opts.since) qb = qb.where("updated_at", ">=", opts.since);
    if (opts.until) qb = qb.where("updated_at", "<", opts.until);
    const rows = await this.page(qb.orderBy("started_at").orderBy("id"), opts.limit ?? 1_000_000, opts.offset ?? 0).execute();
    return rows.map((r) => this.responseRow(r));
  }

  async responseCounts(surveyId: string, q: Q = this.db): Promise<Record<ResponseStatus, number>> {
    const out: Record<ResponseStatus, number> = { partial: 0, complete: 0, screenout: 0, quota_full: 0 };
    const rows = await q
      .selectFrom("responses")
      .select((eb) => ["status", eb.fn.countAll().as("n")])
      .where("survey_id", "=", surveyId)
      .groupBy("status")
      .execute();
    for (const r of rows) out[r.status as ResponseStatus] = Number(r.n);
    return out;
  }

  /** GDPR erasure: delete one response and give back its quota slot. */
  async deleteResponse(id: string): Promise<void> {
    await this.tx(async (q) => {
      const r = await this.getResponse(id, q);
      if (!r) throw new StoreError(`No response '${id}'`, "not_found");
      if (r.status === "complete") {
        for (const quota of r.quotas) {
          await q
            .updateTable("quota_counts")
            .set({ count: sql`case when ${sql.ref("count")} > 0 then ${sql.ref("count")} - 1 else 0 end` })
            .where("survey_id", "=", r.surveyId)
            .where("quota_id", "=", quota)
            .execute();
        }
      }
      await q.deleteFrom("responses").where("id", "=", id).execute();
    });
  }

  // -------------------------------------------------------------------------
  // Contacts, lists, suppressions
  // -------------------------------------------------------------------------

  async upsertContact(c: { email: string; name?: string; attributes?: Record<string, string>; consentSource?: string; consentAt?: string }): Promise<string> {
    const email = c.email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new StoreError(`Invalid email '${email}'`);
    const found = await this.db.selectFrom("contacts").select("id").where(this.emailIs("email", email)).executeTakeFirst();
    if (found) {
      await this.db
        .updateTable("contacts")
        .set((eb) => ({
          name: eb.fn.coalesce(eb.val(c.name ?? null), "name"),
          attributes_json: eb.fn.coalesce(eb.val(json(c.attributes)), "attributes_json"),
          consent_source: eb.fn.coalesce(eb.val(c.consentSource ?? null), "consent_source"),
          consent_at: eb.fn.coalesce(eb.val(c.consentAt ?? null), "consent_at"),
        }))
        .where("id", "=", String(found.id))
        .execute();
      return String(found.id);
    }
    const id = randomUUID();
    await this.db
      .insertInto("contacts")
      .values({ id, email, name: c.name ?? null, attributes_json: json(c.attributes), consent_source: c.consentSource ?? null, consent_at: c.consentAt ?? null, created_at: now() })
      .execute();
    return id;
  }

  async getContact(id: string): Promise<{ id: string; email: string; name: string | null; attributes: Record<string, string> } | null> {
    const r = await this.db.selectFrom("contacts").selectAll().where("id", "=", id).executeTakeFirst();
    return r ? { id: String(r.id), email: String(r.email), name: str(r.name), attributes: parse(r.attributes_json, {}) } : null;
  }

  async findContactByEmail(email: string): Promise<{ id: string; email: string; name: string | null; attributes: Record<string, string> } | null> {
    const r = await this.db.selectFrom("contacts").select("id").where(this.emailIs("email", email.trim())).executeTakeFirst();
    return r ? this.getContact(String(r.id)) : null;
  }

  async createList(name: string): Promise<string> {
    const id = randomUUID();
    await this.db.insertInto("lists").values({ id, name, created_at: now() }).execute();
    return id;
  }

  async addToList(listId: string, contactIds: string[]): Promise<void> {
    await this.tx(async (q) => {
      for (const c of new Set(contactIds)) {
        const there = await q.selectFrom("list_members").select("list_id").where("list_id", "=", listId).where("contact_id", "=", c).executeTakeFirst();
        if (!there) await q.insertInto("list_members").values({ list_id: listId, contact_id: c }).execute();
      }
    });
  }

  async suppress(email: string, reason: "unsubscribe" | "bounce" | "complaint" | "manual", detail?: string): Promise<void> {
    await this.tx(async (q) => {
      if (!(await this.isSuppressed(email, q))) await q.insertInto("suppressions").values({ email: email.trim(), reason, detail: detail ?? null, created_at: now() }).execute();
      await q
        .updateTable("email_queue")
        .set({ status: "suppressed" })
        .where(sql<boolean>`lower(${sql.ref("to_email")}) = ${email.trim().toLowerCase()}`)
        .where("status", "=", "queued")
        .execute();
    });
  }

  async isSuppressed(email: string, q: Q = this.db): Promise<boolean> {
    return (await q.selectFrom("suppressions").select("email").where(this.emailIs("email", email)).executeTakeFirst()) !== undefined;
  }

  async listSuppressions(): Promise<{ email: string; reason: string; detail: string | null; createdAt: string }[]> {
    const rows = await this.db.selectFrom("suppressions").select(["email", "reason", "detail", "created_at"]).orderBy("created_at", "desc").execute();
    return rows.map((r) => ({ email: String(r.email), reason: String(r.reason), detail: str(r.detail), createdAt: String(r.created_at) }));
  }

  // -------------------------------------------------------------------------
  // Mail accounts (the user's own SMTP / provider)
  // -------------------------------------------------------------------------

  private requireSecrets(): Secrets {
    if (!this.secrets) throw new StoreError("Set WEXMIRA_SECRET to store mail credentials");
    return this.secrets;
  }

  async addMailAccount(a: { name: string; provider: string; fromEmail: string; fromName?: string; replyTo?: string; config: unknown; ratePerMinute?: number; dailyLimit?: number; isDefault?: boolean }): Promise<string> {
    const id = randomUUID();
    const enc = this.requireSecrets().encrypt(a.config);
    // Defaults from Admin > Email for what the caller leaves out.
    const dailyDefault = await this.setting<number>("email.defaultDailyLimit");
    const fromName = a.fromName ?? ((await this.setting<string>("email.defaultFromName")) || undefined);
    const replyTo = a.replyTo ?? ((await this.setting<string>("email.defaultReplyTo")) || undefined);
    const ratePerMinute = a.ratePerMinute ?? (await this.setting<number>("email.defaultRatePerMinute"));
    const dailyLimit = a.dailyLimit ?? (dailyDefault > 0 ? dailyDefault : undefined);
    await this.tx(async (q) => {
      if (a.isDefault) await q.updateTable("mail_accounts").set({ is_default: 0 }).execute();
      await q
        .insertInto("mail_accounts")
        .values({
          id,
          name: a.name,
          provider: a.provider,
          from_email: a.fromEmail,
          from_name: fromName ?? null,
          reply_to: replyTo ?? null,
          config_enc: enc,
          rate_per_minute: ratePerMinute,
          daily_limit: dailyLimit ?? null,
          is_default: a.isDefault ? 1 : 0,
          created_at: now(),
        })
        .execute();
    });
    return id;
  }

  /** Accounts without credentials: safe to show to agents and in the UI. */
  async listMailAccounts(): Promise<{ id: string; name: string; provider: string; fromEmail: string; ratePerMinute: number; dailyLimit: number | null; isDefault: boolean; verifiedAt: string | null }[]> {
    const rows = await this.db.selectFrom("mail_accounts").selectAll().orderBy("created_at").execute();
    return rows.map((x) => ({
      id: String(x.id),
      name: String(x.name),
      provider: String(x.provider),
      fromEmail: String(x.from_email),
      ratePerMinute: Number(x.rate_per_minute),
      dailyLimit: x.daily_limit === null ? null : Number(x.daily_limit),
      isDefault: Number(x.is_default) === 1,
      verifiedAt: str(x.verified_at),
    }));
  }

  /** Full account with decrypted config. Only the mail worker should call this. */
  async getMailAccountSecret(id: string): Promise<{ id: string; provider: string; fromEmail: string; fromName: string | null; replyTo: string | null; ratePerMinute: number; dailyLimit: number | null; config: Record<string, unknown> }> {
    const r = await this.db.selectFrom("mail_accounts").selectAll().where("id", "=", id).executeTakeFirst();
    if (!r) throw new StoreError(`No mail account '${id}'`, "not_found");
    return {
      id,
      provider: String(r.provider),
      fromEmail: String(r.from_email),
      fromName: str(r.from_name),
      replyTo: str(r.reply_to),
      ratePerMinute: Number(r.rate_per_minute),
      dailyLimit: r.daily_limit === null ? null : Number(r.daily_limit),
      config: this.requireSecrets().decrypt(String(r.config_enc)),
    };
  }

  async markMailAccountVerified(id: string): Promise<void> {
    await this.db.updateTable("mail_accounts").set({ verified_at: now() }).where("id", "=", id).execute();
  }

  // -------------------------------------------------------------------------
  // Campaigns and the email queue
  // -------------------------------------------------------------------------

  async createCampaign(c: { surveyId: string; listId: string; accountId: string; subject: string; bodyHtml: string; bodyText?: string; sendAt?: string; reminders?: { afterDays: number; subject?: string }[] }): Promise<string> {
    await this.getSurveyRow(c.surveyId);
    const id = randomUUID();
    await this.db
      .insertInto("campaigns")
      .values({
        id,
        survey_id: c.surveyId,
        list_id: c.listId,
        account_id: c.accountId,
        subject: c.subject,
        body_html: c.bodyHtml,
        body_text: c.bodyText ?? null,
        reminders_json: json(c.reminders),
        send_at: c.sendAt ?? null,
        created_at: now(),
      })
      .execute();
    return id;
  }

  async getCampaign(id: string, q: Q = this.db): Promise<CampaignRow | null> {
    const r = await q.selectFrom("campaigns").selectAll().where("id", "=", id).executeTakeFirst();
    if (!r) return null;
    return {
      id: String(r.id),
      surveyId: String(r.survey_id),
      listId: str(r.list_id),
      accountId: str(r.account_id),
      subject: String(r.subject),
      bodyHtml: String(r.body_html),
      bodyText: str(r.body_text),
      status: String(r.status),
      sendAt: str(r.send_at),
    };
  }

  /**
   * Put one invitation per list member on the queue. Suppressed addresses and
   * contacts already queued for this campaign are skipped. Templates are
   * rendered later by the mail package; the queue stores them as written.
   */
  async enqueueCampaign(campaignId: string): Promise<{ queued: number; skippedSuppressed: number; skippedDuplicate: number }> {
    return this.tx(async (q) => {
      const c = await this.getCampaign(campaignId, q);
      if (!c) throw new StoreError(`No campaign '${campaignId}'`, "not_found");
      const members = await q
        .selectFrom("list_members as m")
        .innerJoin("contacts as c", "c.id", "m.contact_id")
        .select(["c.id", "c.email"])
        .where("m.list_id", "=", c.listId ?? "")
        .execute();
      let queued = 0;
      let skippedSuppressed = 0;
      let skippedDuplicate = 0;
      const at = c.sendAt ?? now();
      for (const m of members) {
        if (await this.isSuppressed(String(m.email), q)) {
          skippedSuppressed++;
          continue;
        }
        if (await q.selectFrom("email_queue").select("id").where("campaign_id", "=", campaignId).where("contact_id", "=", String(m.id)).where("kind", "=", "invite").executeTakeFirst()) {
          skippedDuplicate++;
          continue;
        }
        await this.enqueueEmail(
          {
            campaignId,
            ...(c.accountId ? { accountId: c.accountId } : {}),
            contactId: String(m.id),
            toEmail: String(m.email),
            kind: "invite",
            subject: c.subject,
            bodyHtml: c.bodyHtml,
            ...(c.bodyText !== null ? { bodyText: c.bodyText } : {}),
            sendAt: at,
          },
          q,
        );
        queued++;
      }
      await q.updateTable("campaigns").set({ status: c.sendAt ? "scheduled" : "sending" }).where("id", "=", campaignId).execute();
      return { queued, skippedSuppressed, skippedDuplicate };
    });
  }

  async enqueueEmail(
    e: { campaignId?: string; accountId?: string; contactId?: string; toEmail: string; kind?: "invite" | "reminder" | "test" | "notification"; subject: string; bodyHtml: string; bodyText?: string; sendAt?: string },
    q: Q = this.db,
  ): Promise<{ id: string; token: string }> {
    const id = randomUUID();
    const token = randomBytes(18).toString("base64url");
    const status = e.kind !== "test" && (await this.isSuppressed(e.toEmail, q)) ? "suppressed" : "queued";
    await q
      .insertInto("email_queue")
      .values({
        id,
        campaign_id: e.campaignId ?? null,
        account_id: e.accountId ?? null,
        contact_id: e.contactId ?? null,
        to_email: e.toEmail,
        kind: e.kind ?? "invite",
        token,
        subject: e.subject,
        body_html: e.bodyHtml,
        body_text: e.bodyText ?? null,
        status,
        next_attempt_at: e.sendAt ?? now(),
        created_at: now(),
      })
      .execute();
    return { id, token };
  }

  private queueRow(r: Row): QueueRow {
    return {
      id: String(r.id),
      campaignId: str(r.campaign_id),
      accountId: str(r.account_id),
      contactId: str(r.contact_id),
      toEmail: String(r.to_email),
      kind: String(r.kind),
      token: String(r.token),
      subject: String(r.subject),
      bodyHtml: String(r.body_html),
      bodyText: str(r.body_text),
      status: String(r.status),
      attempts: Number(r.attempts),
      nextAttemptAt: String(r.next_attempt_at),
      lastError: str(r.last_error),
      createdAt: String(r.created_at),
      sentAt: str(r.sent_at),
      respondedAt: str(r.responded_at),
    };
  }

  /**
   * Claim up to `limit` due emails for one worker; they stay locked for lockSeconds.
   * Each row is taken with a conditional UPDATE, so two workers (even on
   * different machines sharing one PostgreSQL or MySQL server) never send the same email.
   */
  async claimDue(limit: number, lockSeconds = 120, at = new Date()): Promise<QueueRow[]> {
    const iso = at.toISOString();
    const free = (eb: any) => eb.or([eb("locked_until", "is", null), eb("locked_until", "<=", iso)]);
    const rows = await this.page(
      this.db
        .selectFrom("email_queue as q")
        .leftJoin("campaigns as c", "c.id", "q.campaign_id")
        .selectAll("q")
        .where("q.status", "in", ["queued", "sending"])
        .where("q.next_attempt_at", "<=", iso)
        .where((eb) => eb.or([eb("q.locked_until", "is", null), eb("q.locked_until", "<=", iso)]))
        .where((eb) => eb.or([eb("c.status", "is", null), eb("c.status", "not in", ["paused", "cancelled"])]))
        .orderBy("q.next_attempt_at")
        .orderBy("q.id"),
      limit,
    ).execute();
    const until = new Date(at.getTime() + lockSeconds * 1000).toISOString();
    const claimed: QueueRow[] = [];
    for (const r of rows) {
      const u = await this.db
        .updateTable("email_queue")
        .set({ status: "sending", locked_until: until, attempts: sql`attempts + 1` })
        .where("id", "=", String(r.id))
        .where("status", "in", ["queued", "sending"])
        .where(free)
        .executeTakeFirst();
      if (Number(u.numUpdatedRows) === 1) claimed.push(this.queueRow({ ...r, status: "sending", attempts: Number(r.attempts) + 1 }));
    }
    return claimed;
  }

  async markSent(id: string, providerMessageId?: string): Promise<void> {
    await this.db.updateTable("email_queue").set({ status: "sent", sent_at: now(), provider_message_id: providerMessageId ?? null, locked_until: null, last_error: null }).where("id", "=", id).execute();
  }

  /** Retry with exponential backoff (1, 4, 16, 64 min...) until maxAttempts, then failed. */
  async markFailed(id: string, error: string, opts: { permanent?: boolean; maxAttempts?: number } = {}): Promise<void> {
    const r = await this.db.selectFrom("email_queue").select("attempts").where("id", "=", id).executeTakeFirst();
    if (!r) return;
    const attempts = Number(r.attempts);
    if (opts.permanent || attempts >= (opts.maxAttempts ?? 5)) {
      await this.db.updateTable("email_queue").set({ status: "failed", last_error: error.slice(0, 2000), locked_until: null }).where("id", "=", id).execute();
      return;
    }
    const next = new Date(Date.now() + 60_000 * 4 ** (attempts - 1)).toISOString();
    await this.db.updateTable("email_queue").set({ status: "queued", last_error: error.slice(0, 2000), next_attempt_at: next, locked_until: null }).where("id", "=", id).execute();
  }

  /** A claimed email whose address was suppressed after it was queued. */
  async markQueueSuppressed(id: string): Promise<void> {
    await this.db.updateTable("email_queue").set({ status: "suppressed", locked_until: null }).where("id", "=", id).execute();
  }

  /** Give a claimed email back untouched (over the rate limit) for a later attempt. */
  async deferQueued(id: string, nextAttemptAt: string): Promise<void> {
    await this.db
      .updateTable("email_queue")
      .set({ status: "queued", attempts: sql`attempts - 1`, locked_until: null, next_attempt_at: nextAttemptAt })
      .where("id", "=", id)
      .execute();
  }

  async findByToken(token: string): Promise<QueueRow | null> {
    const r = await this.db.selectFrom("email_queue").selectAll().where("token", "=", token).executeTakeFirst();
    return r ? this.queueRow(r) : null;
  }

  /** Emails sent by an account since a time (for per-minute and daily limits). */
  async sentSince(accountId: string, sinceIso: string): Promise<number> {
    const r = await this.db
      .selectFrom("email_queue")
      .select((eb) => eb.fn.countAll().as("n"))
      .where("account_id", "=", accountId)
      .where("sent_at", ">=", sinceIso)
      .executeTakeFirstOrThrow();
    return Number(r.n);
  }

  async queueStats(campaignId?: string): Promise<Record<string, number>> {
    const rows = await this.db
      .selectFrom("email_queue")
      .select((eb) => ["status", eb.fn.countAll().as("n")])
      .$call((b) => (campaignId ? b.where("campaign_id", "=", campaignId) : b))
      .groupBy("status")
      .execute();
    const out: Record<string, number> = {};
    for (const r of rows) out[String(r.status)] = Number(r.n);
    if (campaignId) {
      const r = await this.db
        .selectFrom("email_queue")
        .select((eb) => eb.fn.countAll().as("n"))
        .where("campaign_id", "=", campaignId)
        .where("responded_at", "is not", null)
        .executeTakeFirstOrThrow();
      out.responded = Number(r.n);
    }
    return out;
  }

  async listQueue(opts: { campaignId?: string; status?: string; limit?: number } = {}): Promise<QueueRow[]> {
    let qb = this.db.selectFrom("email_queue").selectAll();
    if (opts.campaignId) qb = qb.where("campaign_id", "=", opts.campaignId);
    if (opts.status) qb = qb.where("status", "=", opts.status);
    const rows = await this.page(qb.orderBy("created_at", "desc").orderBy("id"), opts.limit ?? 100).execute();
    return rows.map((r) => this.queueRow(r));
  }

  async setCampaignStatus(campaignId: string, status: "paused" | "sending" | "cancelled" | "done"): Promise<void> {
    await this.tx(async (q) => {
      await q.updateTable("campaigns").set({ status }).where("id", "=", campaignId).execute();
      if (status === "cancelled") await q.updateTable("email_queue").set({ status: "cancelled" }).where("campaign_id", "=", campaignId).where("status", "=", "queued").execute();
    });
  }

  /**
   * Queue reminders for invitees who have not responded, are not suppressed
   * and whose invite was sent at least afterDays ago.
   */
  async enqueueReminders(campaignId: string, afterDays: number, subject?: string): Promise<number> {
    return this.tx(async (q) => {
      const c = await this.getCampaign(campaignId, q);
      if (!c) throw new StoreError(`No campaign '${campaignId}'`, "not_found");
      const cutoff = new Date(Date.now() - afterDays * 86_400_000).toISOString();
      const rows = await q
        .selectFrom("email_queue")
        .selectAll()
        .where("campaign_id", "=", campaignId)
        .where("kind", "=", "invite")
        .where("status", "=", "sent")
        .where("responded_at", "is", null)
        .where("sent_at", "<=", cutoff)
        .orderBy("created_at")
        .execute();
      let n = 0;
      for (const r of rows) {
        if (await this.isSuppressed(String(r.to_email), q)) continue;
        const already = await q
          .selectFrom("email_queue")
          .select("id")
          .where("campaign_id", "=", campaignId)
          .where("contact_id", "=", str(r.contact_id))
          .where("kind", "=", "reminder")
          .where("created_at", ">=", cutoff)
          .executeTakeFirst();
        if (already) continue;
        await this.enqueueEmail(
          {
            campaignId,
            ...(c.accountId ? { accountId: c.accountId } : {}),
            ...(r.contact_id ? { contactId: String(r.contact_id) } : {}),
            toEmail: String(r.to_email),
            kind: "reminder",
            subject: subject ?? `Reminder: ${c.subject}`,
            bodyHtml: c.bodyHtml,
            ...(c.bodyText !== null ? { bodyText: c.bodyText } : {}),
          },
          q,
        );
        n++;
      }
      return n;
    });
  }

  // -------------------------------------------------------------------------
  // Managing accounts, contacts, campaigns and the queue (MCP tools and the Email pages)
  // -------------------------------------------------------------------------

  /**
   * Change an account. Credentials in `config` are merged into the stored ones
   * (leave out pass to keep the current password); a login change clears verifiedAt.
   */
  async updateMailAccount(
    id: string,
    p: { name?: string; fromEmail?: string; fromName?: string | null; replyTo?: string | null; config?: Record<string, unknown>; ratePerMinute?: number; dailyLimit?: number | null; isDefault?: boolean },
  ): Promise<void> {
    const cur = await this.getMailAccountSecret(id);
    await this.tx(async (q) => {
      if (p.isDefault) await q.updateTable("mail_accounts").set({ is_default: 0 }).execute();
      const set: Row = {};
      if (p.name !== undefined) set.name = p.name;
      if (p.fromEmail !== undefined) set.from_email = p.fromEmail;
      if (p.fromName !== undefined) set.from_name = p.fromName;
      if (p.replyTo !== undefined) set.reply_to = p.replyTo;
      if (p.ratePerMinute !== undefined) set.rate_per_minute = p.ratePerMinute;
      if (p.dailyLimit !== undefined) set.daily_limit = p.dailyLimit;
      if (p.isDefault !== undefined) set.is_default = p.isDefault ? 1 : 0;
      if (p.config) {
        const merged = { ...cur.config, ...p.config };
        for (const [k, v] of Object.entries(merged)) if (v === null) delete merged[k];
        set.config_enc = this.requireSecrets().encrypt(merged);
        set.verified_at = null;
      }
      if (Object.keys(set).length) await q.updateTable("mail_accounts").set(set).where("id", "=", id).execute();
    });
  }

  /** Remove an account. Refused while it still has emails waiting to go out. */
  async deleteMailAccount(id: string): Promise<void> {
    await this.getMailAccountSecret(id);
    await this.tx(async (q) => {
      const waiting = await q.selectFrom("email_queue").select((eb) => eb.fn.countAll().as("n")).where("account_id", "=", id).where("status", "in", ["queued", "sending"]).executeTakeFirstOrThrow();
      if (Number(waiting.n) > 0) throw new StoreError(`This account still has ${waiting.n} emails waiting; cancel their campaigns or wait until they are sent`, "conflict");
      await q.updateTable("email_queue").set({ account_id: null }).where("account_id", "=", id).execute();
      await q.updateTable("campaigns").set({ account_id: null }).where("account_id", "=", id).execute();
      await q.deleteFrom("mail_accounts").where("id", "=", id).execute();
    });
  }

  /** Lists with their member counts, newest first. */
  async listLists(): Promise<{ id: string; name: string; members: number; createdAt: string }[]> {
    const rows = await this.db
      .selectFrom("lists as l")
      .leftJoin("list_members as m", "m.list_id", "l.id")
      .select((eb) => ["l.id", "l.name", "l.created_at", eb.fn.count("m.contact_id").as("n")])
      .groupBy(["l.id", "l.name", "l.created_at"])
      .orderBy("l.created_at", "desc")
      .execute();
    return rows.map((r) => ({ id: String(r.id), name: String(r.name), members: Number(r.n), createdAt: String(r.created_at) }));
  }

  async renameList(id: string, name: string): Promise<void> {
    const r = await this.db.updateTable("lists").set({ name }).where("id", "=", id).executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) throw new StoreError(`No list '${id}'`, "not_found");
  }

  /** Delete a list (the contacts stay). Refused while a campaign for it is still sending or scheduled. */
  async deleteList(id: string): Promise<void> {
    await this.tx(async (q) => {
      if (!(await q.selectFrom("lists").select("id").where("id", "=", id).executeTakeFirst())) throw new StoreError(`No list '${id}'`, "not_found");
      const busy = await q.selectFrom("campaigns").select("id").where("list_id", "=", id).where("status", "in", ["draft", "scheduled", "sending", "paused"]).executeTakeFirst();
      if (busy) throw new StoreError(`Campaign ${busy.id} still uses this list; cancel or finish it first`, "conflict");
      await q.updateTable("campaigns").set({ list_id: null }).where("list_id", "=", id).execute();
      await q.deleteFrom("list_members").where("list_id", "=", id).execute();
      await q.deleteFrom("lists").where("id", "=", id).execute();
    });
  }

  async removeFromList(listId: string, contactIds: string[]): Promise<number> {
    if (!contactIds.length) return 0;
    const r = await this.db.deleteFrom("list_members").where("list_id", "=", listId).where("contact_id", "in", contactIds).executeTakeFirst();
    return Number(r.numDeletedRows);
  }

  /** Contacts, optionally of one list and matching a search (email or name), with their suppression state. */
  async listContacts(opts: { listId?: string; search?: string; limit?: number; offset?: number } = {}): Promise<{
    total: number;
    contacts: { id: string; email: string; name: string | null; attributes: Record<string, string>; consentSource: string | null; consentAt: string | null; createdAt: string; suppressed: string | null }[];
  }> {
    const base = () => {
      let qb = this.db.selectFrom("contacts as c");
      if (opts.listId) qb = qb.innerJoin("list_members as m", "m.contact_id", "c.id").where("m.list_id", "=", opts.listId);
      const s = opts.search?.trim().toLowerCase();
      if (s) qb = qb.where((eb) => eb.or([eb(sql`lower(${sql.ref("c.email")})`, "like", `%${s}%`), eb(sql`lower(${sql.ref("c.name")})`, "like", `%${s}%`)]));
      return qb;
    };
    const total = Number((await base().select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n);
    const rows = await this.page(base().selectAll("c").orderBy("c.created_at", "desc").orderBy("c.id"), opts.limit ?? 100, opts.offset ?? 0).execute();
    const sup = new Map((await this.listSuppressions()).map((x) => [x.email.toLowerCase(), x.reason]));
    return {
      total,
      contacts: rows.map((r) => ({
        id: String(r.id),
        email: String(r.email),
        name: str(r.name),
        attributes: parse(r.attributes_json, {}),
        consentSource: str(r.consent_source),
        consentAt: str(r.consent_at),
        createdAt: String(r.created_at),
        suppressed: sup.get(String(r.email).toLowerCase()) ?? null,
      })),
    };
  }

  /** Erase a contact (GDPR): removed from every list; emails still queued to it are cancelled. Suppressions stay. */
  async deleteContact(id: string): Promise<void> {
    await this.tx(async (q) => {
      if (!(await q.selectFrom("contacts").select("id").where("id", "=", id).executeTakeFirst())) throw new StoreError(`No contact '${id}'`, "not_found");
      await q.updateTable("email_queue").set({ status: "cancelled" }).where("contact_id", "=", id).where("status", "=", "queued").execute();
      await q.deleteFrom("list_members").where("contact_id", "=", id).execute();
      await q.deleteFrom("contacts").where("id", "=", id).execute();
    });
  }

  /**
   * Take an address off the suppression list. Only manual and bounce entries:
   * someone who unsubscribed or complained must sign up again themselves.
   */
  async unsuppress(email: string): Promise<void> {
    const r = await this.db.selectFrom("suppressions").select(["email", "reason"]).where(this.emailIs("email", email)).executeTakeFirst();
    if (!r) throw new StoreError(`${email} is not suppressed`, "not_found");
    if (r.reason === "unsubscribe" || r.reason === "complaint") throw new StoreError(`${email} ${r.reason === "unsubscribe" ? "unsubscribed" : "complained"} themselves; only they can opt in again`, "conflict");
    await this.db.deleteFrom("suppressions").where(this.emailIs("email", email)).execute();
  }

  /** Campaigns (optionally for one survey), newest first, with queue counts. */
  async listCampaigns(surveyId?: string): Promise<(CampaignRow & { listName: string | null; accountName: string | null; reminders: { afterDays: number; subject?: string }[]; createdAt: string; stats: Record<string, number> })[]> {
    await this.finishCampaigns();
    const rows = await this.db
      .selectFrom("campaigns as c")
      .leftJoin("lists as l", "l.id", "c.list_id")
      .leftJoin("mail_accounts as a", "a.id", "c.account_id")
      .selectAll("c")
      .select(["l.name as list_name", "a.name as account_name"])
      .$call((b) => (surveyId ? b.where("c.survey_id", "=", surveyId) : b))
      .orderBy("c.created_at", "desc")
      .execute();
    const out = [];
    for (const r of rows) {
      const c = (await this.getCampaign(String(r.id)))!;
      out.push({ ...c, listName: str(r.list_name), accountName: str(r.account_name), reminders: parse(r.reminders_json, []), createdAt: String(r.created_at), stats: await this.queueStats(c.id) });
    }
    return out;
  }

  /** Edit a campaign that has not been sent yet. */
  async updateCampaign(id: string, p: { listId?: string; accountId?: string; subject?: string; bodyHtml?: string; bodyText?: string | null; sendAt?: string | null; reminders?: { afterDays: number; subject?: string }[] }): Promise<void> {
    const c = await this.getCampaign(id);
    if (!c) throw new StoreError(`No campaign '${id}'`, "not_found");
    if (c.status !== "draft") throw new StoreError(`Campaign is ${c.status}; only drafts can be edited`, "conflict");
    const set: Row = {};
    if (p.listId !== undefined) set.list_id = p.listId;
    if (p.accountId !== undefined) set.account_id = p.accountId;
    if (p.subject !== undefined) set.subject = p.subject;
    if (p.bodyHtml !== undefined) set.body_html = p.bodyHtml;
    if (p.bodyText !== undefined) set.body_text = p.bodyText;
    if (p.sendAt !== undefined) set.send_at = p.sendAt;
    if (p.reminders !== undefined) set.reminders_json = json(p.reminders);
    if (Object.keys(set).length) await this.db.updateTable("campaigns").set(set).where("id", "=", id).execute();
  }

  /** Delete a draft campaign, or a finished/cancelled one with its queue rows (sent invite links stop tracking). */
  async deleteCampaign(id: string): Promise<void> {
    const c = await this.getCampaign(id);
    if (!c) throw new StoreError(`No campaign '${id}'`, "not_found");
    if (["scheduled", "sending", "paused"].includes(c.status)) throw new StoreError(`Campaign is ${c.status}; cancel it first`, "conflict");
    await this.tx(async (q) => {
      await q.deleteFrom("email_queue").where("campaign_id", "=", id).execute();
      await q.deleteFrom("campaigns").where("id", "=", id).execute();
    });
  }

  /** Campaigns that were sending and have nothing left to send become "done". */
  async finishCampaigns(): Promise<void> {
    const left = this.db.selectFrom("email_queue").select("campaign_id").where("status", "in", ["queued", "sending"]).where("campaign_id", "is not", null);
    await this.db
      .updateTable("campaigns")
      .set({ status: "done" })
      .where("status", "in", ["sending", "scheduled"])
      .where("id", "not in", left as any)
      .execute();
  }

  /**
   * Send failed emails again: one (queueId), all of a campaign, or all.
   * Attempts start from zero; suppressed addresses are skipped.
   */
  async retryFailed(opts: { queueId?: string; campaignId?: string } = {}): Promise<{ retried: number; skippedSuppressed: number }> {
    return this.tx(async (q) => {
      let qb = q.selectFrom("email_queue").select(["id", "to_email", "campaign_id"]).where("status", "=", "failed");
      if (opts.queueId) qb = qb.where("id", "=", opts.queueId);
      if (opts.campaignId) qb = qb.where("campaign_id", "=", opts.campaignId);
      const rows = await qb.execute();
      if (opts.queueId && !rows.length) throw new StoreError(`Email '${opts.queueId}' is not a failed email`, "conflict");
      let retried = 0;
      let skippedSuppressed = 0;
      const t = now();
      for (const r of rows) {
        if (await this.isSuppressed(String(r.to_email), q)) {
          await q.updateTable("email_queue").set({ status: "suppressed" }).where("id", "=", String(r.id)).execute();
          skippedSuppressed++;
          continue;
        }
        await q.updateTable("email_queue").set({ status: "queued", attempts: 0, next_attempt_at: t, locked_until: null }).where("id", "=", String(r.id)).execute();
        if (r.campaign_id) await q.updateTable("campaigns").set({ status: "sending" }).where("id", "=", String(r.campaign_id)).where("status", "=", "done").execute();
        retried++;
      }
      return { retried, skippedSuppressed };
    });
  }

  /** Cancel one email that has not gone out yet. */
  async cancelQueued(queueId: string): Promise<void> {
    const r = await this.db.updateTable("email_queue").set({ status: "cancelled" }).where("id", "=", queueId).where("status", "=", "queued").executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) throw new StoreError(`Email '${queueId}' is not waiting in the queue`, "conflict");
  }

  // -------------------------------------------------------------------------
  // Collection: rules, invitation tokens and personal links
  // -------------------------------------------------------------------------

  async collectionRules(surveyId: string, q: Q = this.db): Promise<CollectionRules> {
    const { survey } = await this.getDraft(surveyId, q);
    const st = survey.settings ?? {};
    return {
      closeAt: st.closeAt ?? null,
      responseLimit: st.responseLimit ?? null,
      identification: st.identification ?? "anonymous",
      oneResponsePerPerson: st.oneResponsePerPerson ?? false,
      savePartial: st.savePartial ?? true,
    };
  }

  /** Whether the survey takes new responses now, and why not. */
  async collectionStatus(surveyId: string): Promise<CollectionStatus> {
    const row = await this.getSurveyRow(surveyId);
    const rules = await this.collectionRules(surveyId);
    const completes = (await this.responseCounts(surveyId)).complete;
    const reason =
      row.publishedVersion === null
        ? "not published yet"
        : row.status !== "open"
          ? `the survey is ${row.status}`
          : rules.closeAt && Date.now() >= Date.parse(rules.closeAt)
            ? `the close date (${rules.closeAt}) has passed`
            : rules.responseLimit !== null && completes >= rules.responseLimit
              ? `the response limit (${rules.responseLimit}) is reached`
              : null;
    return { status: row.status, accepting: reason === null, reason, completes, ...rules };
  }

  /** Look up an invitation token from an email or a personal link. */
  async findInvite(token: string, q: Q = this.db): Promise<Invite | null> {
    const e = await q
      .selectFrom("email_queue as e")
      .leftJoin("campaigns as c", "c.id", "e.campaign_id")
      .select(["e.token", "e.contact_id", "e.responded_at", "c.survey_id"])
      .where("e.token", "=", token)
      .executeTakeFirst();
    if (e) return { token, kind: "email", surveyId: str(e.survey_id), contactId: str(e.contact_id), respondedAt: str(e.responded_at) };
    const l = await q.selectFrom("survey_links").selectAll().where("token", "=", token).executeTakeFirst();
    return l ? { token, kind: "link", surveyId: String(l.survey_id), contactId: str(l.contact_id), respondedAt: str(l.responded_at) } : null;
  }

  /**
   * One personal link token per member of a list (members who already have
   * one for this survey keep it). For handing out links by SMS, chat or print.
   */
  async createLinks(surveyId: string, listId: string, label?: string): Promise<{ created: number; existing: number }> {
    await this.getSurveyRow(surveyId);
    return this.tx(async (q) => {
      if (!(await q.selectFrom("lists").select("id").where("id", "=", listId).executeTakeFirst())) throw new StoreError(`No list '${listId}'`, "not_found");
      const members = await q.selectFrom("list_members").select("contact_id").where("list_id", "=", listId).execute();
      const have = new Set((await q.selectFrom("survey_links").select("contact_id").where("survey_id", "=", surveyId).execute()).map((r) => str(r.contact_id)));
      let created = 0;
      for (const m of members) {
        if (have.has(String(m.contact_id))) continue;
        await q.insertInto("survey_links").values({ token: randomBytes(18).toString("base64url"), survey_id: surveyId, contact_id: String(m.contact_id), label: label ?? null, created_at: now() }).execute();
        created++;
      }
      return { created, existing: members.length - created };
    });
  }

  async listLinks(surveyId: string, opts: { listId?: string } = {}): Promise<{ token: string; contactId: string | null; email: string | null; name: string | null; label: string | null; createdAt: string; respondedAt: string | null }[]> {
    let qb = this.db
      .selectFrom("survey_links as l")
      .leftJoin("contacts as c", "c.id", "l.contact_id")
      .select(["l.token", "l.contact_id", "l.label", "l.created_at", "l.responded_at", "c.email", "c.name"])
      .where("l.survey_id", "=", surveyId);
    if (opts.listId) qb = qb.where("l.contact_id", "in", this.db.selectFrom("list_members").select("contact_id").where("list_id", "=", opts.listId));
    const rows = await qb.orderBy("l.created_at").orderBy("l.token").execute();
    return rows.map((r) => ({ token: String(r.token), contactId: str(r.contact_id), email: str(r.email), name: str(r.name), label: str(r.label), createdAt: String(r.created_at), respondedAt: str(r.responded_at) }));
  }

  /** Withdraw personal links (all of a survey, or the given tokens): they stop working. */
  async deleteLinks(surveyId: string, tokens?: string[]): Promise<number> {
    let qb = this.db.deleteFrom("survey_links").where("survey_id", "=", surveyId);
    if (tokens) qb = qb.where("token", "in", tokens.length ? tokens : [""]);
    return Number((await qb.executeTakeFirst()).numDeletedRows);
  }

  // -------------------------------------------------------------------------
  // Users and sign-in sessions (web UI)
  // -------------------------------------------------------------------------

  private userRow(r: Row): UserRow {
    return {
      id: String(r.id),
      email: String(r.email),
      name: str(r.name),
      role: r.role as UserRole,
      disabled: Number(r.disabled) === 1,
      createdAt: String(r.created_at),
      lastLoginAt: str(r.last_login_at),
    };
  }

  async countUsers(): Promise<number> {
    const r = await this.db.selectFrom("users").select((eb) => eb.fn.countAll().as("n")).executeTakeFirst();
    return Number(r?.n ?? 0);
  }

  async listUsers(): Promise<UserRow[]> {
    return (await this.db.selectFrom("users").selectAll().orderBy("created_at").execute()).map((r) => this.userRow(r));
  }

  async getUser(id: string, q: Q = this.db): Promise<UserRow> {
    const r = await q.selectFrom("users").selectAll().where("id", "=", id).executeTakeFirst();
    if (!r) throw new StoreError(`No user '${id}'`, "not_found");
    return this.userRow(r);
  }

  async createUser(u: { email: string; name?: string; role: UserRole; password: string }): Promise<UserRow> {
    const email = normEmail(u.email);
    await this.checkPassword(u.password);
    const name = normName(u.name);
    if (!USER_ROLES.includes(u.role)) throw new StoreError(`Role must be one of ${USER_ROLES.join(", ")}`);
    if (await this.db.selectFrom("users").select("id").where("email", "=", email).executeTakeFirst()) throw new StoreError(`A user with email ${email} already exists`, "conflict");
    const id = randomUUID();
    await this.db
      .insertInto("users")
      .values({ id, email, name, role: u.role, password_hash: await hashPassword(u.password), disabled: 0, created_at: now() })
      .execute();
    return this.getUser(id);
  }

  /** Change name, role, disabled or password. The last active admin can't be demoted or disabled. */
  async updateUser(id: string, patch: { name?: string | null; role?: UserRole; disabled?: boolean; password?: string; email?: string }): Promise<UserRow> {
    if (patch.password !== undefined) await this.checkPassword(patch.password); // reads settings: outside the transaction
    return this.tx(async (q) => {
      const cur = await this.getUser(id, q);
      if (patch.role && !USER_ROLES.includes(patch.role)) throw new StoreError(`Role must be one of ${USER_ROLES.join(", ")}`);
      const losesAdmin = cur.role === "admin" && !cur.disabled && ((patch.role && patch.role !== "admin") || patch.disabled === true);
      if (losesAdmin && (await this.activeAdmins(q)) <= 1) throw new StoreError("This is the last active admin; make someone else admin first", "conflict");
      const set: Row = {};
      if (patch.name !== undefined) set.name = normName(patch.name);
      if (patch.role) set.role = patch.role;
      if (patch.disabled !== undefined) set.disabled = patch.disabled ? 1 : 0;
      if (patch.email !== undefined) {
        const email = normEmail(patch.email);
        const taken = await q.selectFrom("users").select("id").where("email", "=", email).where("id", "!=", id).executeTakeFirst();
        if (taken) throw new StoreError(`A user with email ${email} already exists`, "conflict");
        set.email = email;
      }
      if (patch.password !== undefined) {
        set.password_hash = await hashPassword(patch.password);
      }
      if (Object.keys(set).length) await q.updateTable("users").set(set).where("id", "=", id).execute();
      // A new password or a disabled account signs the user out everywhere.
      if (patch.password !== undefined || patch.disabled === true) await q.deleteFrom("sessions").where("user_id", "=", id).execute();
      return this.getUser(id, q);
    });
  }

  async deleteUser(id: string): Promise<void> {
    await this.tx(async (q) => {
      const cur = await this.getUser(id, q);
      if (cur.role === "admin" && !cur.disabled && (await this.activeAdmins(q)) <= 1) throw new StoreError("This is the last active admin and can't be deleted", "conflict");
      await q.deleteFrom("sessions").where("user_id", "=", id).execute();
      await q.deleteFrom("users").where("id", "=", id).execute();
    });
  }

  private async activeAdmins(q: Q): Promise<number> {
    const r = await q.selectFrom("users").select((eb) => eb.fn.countAll().as("n")).where("role", "=", "admin").where("disabled", "=", 0).executeTakeFirst();
    return Number(r?.n ?? 0);
  }

  /** Check an email and password. Returns the user, or null (unknown email, wrong password or disabled). */
  async verifyLogin(email: string, password: string): Promise<UserRow | null> {
    if (password.length > USER_LIMITS.password) return null; // no such password can exist; don't spend scrypt time on it
    const r =await this.db.selectFrom("users").selectAll().where("email", "=", normEmail(email, false)).executeTakeFirst();
    // Hash anyway for unknown emails, so timing does not reveal which accounts exist.
    const ok = await verifyPassword(password, r ? String(r.password_hash) : DUMMY_HASH);
    if (!r || !ok || Number(r.disabled) === 1) return null;
    await this.db.updateTable("users").set({ last_login_at: now() }).where("id", "=", String(r.id)).execute();
    return this.getUser(String(r.id));
  }

  /** A new session; returns the token for the cookie (the database keeps only its hash). */
  async createSession(userId: string, ttlHours?: number): Promise<{ token: string; expiresAt: string }> {
    const token = randomBytes(32).toString("base64url");
    const hours = ttlHours ?? (await this.setting<number>("security.sessionHours"));
    const expiresAt = new Date(Date.now() + hours * 3_600_000).toISOString();
    await this.db.insertInto("sessions").values({ id: tokenHash(token), user_id: userId, created_at: now(), expires_at: expiresAt }).execute();
    // Housekeeping: drop expired sessions.
    await this.db.deleteFrom("sessions").where("expires_at", "<", new Date().toISOString()).execute();
    return { token, expiresAt };
  }

  /** The signed-in user for a session token, or null when it is unknown, expired or the user is disabled. */
  async sessionUser(token: string): Promise<UserRow | null> {
    if (!token) return null;
    const s = await this.db.selectFrom("sessions").select(["user_id", "expires_at"]).where("id", "=", tokenHash(token)).executeTakeFirst();
    if (!s || String(s.expires_at) < new Date().toISOString()) return null;
    const user = await this.getUser(String(s.user_id)).catch(() => null);
    return user && !user.disabled ? user : null;
  }

  async deleteSession(token: string): Promise<void> {
    await this.db.deleteFrom("sessions").where("id", "=", tokenHash(token)).execute();
  }

  // -------------------------------------------------------------------------
  // Instance settings (admin dashboard). Effective value: env > database > default.
  // -------------------------------------------------------------------------

  /** Environment used for setting overrides (process.env; tests replace it). */
  env: Record<string, string | undefined> = process.env;
  private settingsCache: { at: number; rows: Map<string, { value: unknown; updatedAt: string; updatedBy: string | null }> } | null = null;

  private async settingRows(): Promise<Map<string, { value: unknown; updatedAt: string; updatedBy: string | null }>> {
    // Two processes (API and MCP) can share a database, so the cache is short.
    if (this.settingsCache && Date.now() - this.settingsCache.at < 2000) return this.settingsCache.rows;
    const rows = await this.db.selectFrom("settings").selectAll().execute();
    const map = new Map(rows.map((r) => [String(r.setting_key), { value: parse<unknown>(r.value_json, null), updatedAt: String(r.updated_at), updatedBy: str(r.updated_by) }]));
    this.settingsCache = { at: Date.now(), rows: map };
    return map;
  }

  /** The value in use for a setting. Secrets come back decrypted (server-side use only). */
  async setting<T = unknown>(key: string): Promise<T> {
    const def = SETTING_BY_KEY.get(key);
    if (!def) throw new StoreError(`Unknown setting '${key}'`, "not_found");
    const env = this.env[envName(def)];
    if (env !== undefined && env !== "") return fromEnv(def, env) as T;
    const row = (await this.settingRows()).get(key);
    if (row === undefined) return def.default as T;
    if (def.secret) {
      const enc = (row.value as { enc?: string } | null)?.enc;
      return (enc && this.secrets ? this.secrets.decrypt<string>(enc) : "") as T;
    }
    return row.value as T;
  }

  /** Settings for the admin pages and tools: secrets masked, with where each value comes from. */
  async listSettings(opts: { group?: SettingGroup; publicOnly?: boolean } = {}): Promise<SettingView[]> {
    const rows = await this.settingRows();
    return SETTINGS.filter((d) => (!opts.group || d.group === opts.group) && (!opts.publicOnly || d.public)).map((d) => {
      const env = this.env[envName(d)];
      const row = rows.get(d.key);
      const source: SettingView["source"] = env !== undefined && env !== "" ? "env" : row ? "database" : "default";
      const raw = source === "env" ? fromEnv(d, env!) : source === "database" ? row!.value : d.default;
      const isSet = d.secret ? source !== "default" : undefined;
      return {
        key: d.key,
        group: d.group,
        label: d.label,
        type: d.type,
        ...(d.help ? { help: d.help } : {}),
        ...(d.options ? { options: d.options } : {}),
        ...(d.min !== undefined ? { min: d.min } : {}),
        ...(d.max !== undefined ? { max: d.max } : {}),
        secret: !!d.secret,
        value: d.secret ? (isSet ? "••••••••" : "") : raw,
        default: d.secret ? "" : d.default,
        source,
        env: envName(d),
        ...(d.secret ? { isSet } : {}),
        updatedAt: row?.updatedAt ?? null,
        updatedBy: row?.updatedBy ?? null,
      };
    });
  }

  /**
   * Change settings: { key: value }. null puts a setting back to its default. Settings set by an environment
   * variable can't be changed here. Secret values are encrypted (needs WEXMIRA_SECRET); "" clears them.
   */
  async updateSettings(patch: Record<string, unknown>, actor = "system"): Promise<{ changed: string[] }> {
    const writes: { key: string; value: unknown; delete: boolean }[] = [];
    const problems: string[] = [];
    for (const [key, v] of Object.entries(patch)) {
      const def = SETTING_BY_KEY.get(key);
      if (!def) {
        problems.push(`Unknown setting '${key}'`);
        continue;
      }
      const env = this.env[envName(def)];
      if (env !== undefined && env !== "") {
        problems.push(`${key} is set by the environment variable ${envName(def)}; change it there`);
        continue;
      }
      if (v === null || (def.secret && v === "")) {
        writes.push({ key, value: null, delete: true });
        continue;
      }
      const c = checkSetting(def, v);
      if ("error" in c) {
        problems.push(c.error);
        continue;
      }
      writes.push({ key, value: def.secret ? { enc: this.requireSecrets().encrypt(c.value) } : c.value, delete: false });
    }
    if (problems.length) throw new StoreError(problems.join("; "), "invalid", problems);
    const t = now();
    await this.tx(async (q) => {
      for (const w of writes) {
        await q.deleteFrom("settings").where("setting_key", "=", w.key).execute();
        if (!w.delete) await q.insertInto("settings").values({ setting_key: w.key, value_json: JSON.stringify(w.value), updated_at: t, updated_by: actor }).execute();
      }
      const shown = Object.fromEntries(writes.map((w) => [w.key, SETTING_BY_KEY.get(w.key)!.secret ? (w.delete ? "(cleared)" : "(changed)") : w.delete ? "(default)" : w.value]));
      if (writes.length) await this.audit(actor, "update_settings", writes.map((w) => w.key).join(", ").slice(0, 900), shown, q);
    });
    this.settingsCache = null;
    return { changed: writes.map((w) => w.key) };
  }

  /** Password rules from the security settings. */
  async checkPassword(p: string): Promise<void> {
    const min = await this.setting<number>("security.passwordMinLength");
    if (p.length < min) throw new StoreError(`Passwords need at least ${min} characters`);
    if (p.length > USER_LIMITS.password) throw new StoreError(`Passwords can have at most ${USER_LIMITS.password} characters`);
    if ((await this.setting<boolean>("security.passwordRequireMixed")) && !(/\p{L}/u.test(p) && /\p{N}/u.test(p))) throw new StoreError("Passwords need both letters and digits");
  }

  // -------------------------------------------------------------------------
  // API keys (HTTP API) and MCP access tokens (the /mcp endpoint). Only a hash is stored.
  // -------------------------------------------------------------------------

  private tokenRow(r: Row): ApiTokenRow {
    return {
      id: String(r.id),
      name: String(r.name),
      kind: (str(r.kind) ?? "api") as ApiTokenRow["kind"],
      role: (str(r.role) ?? "admin") as UserRole,
      prefix: str(r.prefix),
      createdAt: String(r.created_at),
      createdBy: str(r.created_by),
      lastUsedAt: str(r.last_used_at),
      expiresAt: str(r.expires_at),
      revokedAt: str(r.revoked_at),
    };
  }

  /** A new token; the plain token is returned once and never stored. */
  async createApiToken(t: { name: string; kind: "api" | "mcp"; role: UserRole; expiresAt?: string | null; createdBy?: string }): Promise<{ token: string; row: ApiTokenRow }> {
    const name = t.name.trim();
    if (!name || name.length > 120) throw new StoreError("Give the token a name (up to 120 characters)");
    if (!USER_ROLES.includes(t.role)) throw new StoreError(`Role must be one of ${USER_ROLES.join(", ")}`);
    if (t.kind !== "api" && t.kind !== "mcp") throw new StoreError("kind must be api or mcp");
    if (t.expiresAt && (Number.isNaN(Date.parse(t.expiresAt)) || Date.parse(t.expiresAt) <= Date.now())) throw new StoreError("expiresAt must be a future date");
    const token = `wx${t.kind === "mcp" ? "m" : "k"}_${randomBytes(24).toString("base64url")}`;
    const id = randomUUID();
    await this.db
      .insertInto("api_keys")
      .values({
        id,
        name,
        key_hash: tokenHash(token),
        scopes: "all",
        kind: t.kind,
        role: t.role,
        prefix: token.slice(0, 10),
        created_at: now(),
        created_by: t.createdBy ?? null,
        expires_at: t.expiresAt ? new Date(t.expiresAt).toISOString() : null,
      })
      .execute();
    const row = await this.db.selectFrom("api_keys").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
    return { token, row: this.tokenRow(row) };
  }

  async listApiTokens(opts: { kind?: "api" | "mcp"; includeRevoked?: boolean } = {}): Promise<ApiTokenRow[]> {
    let qb = this.db.selectFrom("api_keys").selectAll();
    if (opts.kind === "mcp") qb = qb.where("kind", "=", "mcp");
    if (opts.kind === "api") qb = qb.where((eb) => eb.or([eb("kind", "=", "api"), eb("kind", "is", null)]));
    if (!opts.includeRevoked) qb = qb.where("revoked_at", "is", null);
    return (await qb.orderBy("created_at", "desc").execute()).map((r) => this.tokenRow(r));
  }

  async revokeApiToken(id: string): Promise<ApiTokenRow> {
    const r = await this.db.updateTable("api_keys").set({ revoked_at: now() }).where("id", "=", id).where("revoked_at", "is", null).executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) throw new StoreError(`No active token '${id}'`, "not_found");
    return this.tokenRow(await this.db.selectFrom("api_keys").selectAll().where("id", "=", id).executeTakeFirstOrThrow());
  }

  /** The token's row when it is valid (known, not revoked, not expired); records when it was last used. */
  async tokenCaller(token: string, kind?: "api" | "mcp"): Promise<ApiTokenRow | null> {
    if (!/^wx[km]_[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
    const r = await this.db.selectFrom("api_keys").selectAll().where("key_hash", "=", tokenHash(token)).executeTakeFirst();
    if (!r) return null;
    const row = this.tokenRow(r);
    if (row.revokedAt || (row.expiresAt && row.expiresAt <= new Date().toISOString()) || (kind && row.kind !== kind)) return null;
    // Write "last used" at most once a minute per token.
    if (!row.lastUsedAt || Date.now() - Date.parse(row.lastUsedAt) > 60_000) await this.db.updateTable("api_keys").set({ last_used_at: new Date().toISOString() }).where("id", "=", row.id).execute();
    return row;
  }

  // -------------------------------------------------------------------------
  // Read-only dashboard links
  // -------------------------------------------------------------------------

  private shareRow(r: Row): DashboardShareRow {
    return {
      id: String(r.id),
      surveyId: String(r.survey_id),
      dashboardId: String(r.dashboard_id),
      label: str(r.label),
      prefix: str(r.prefix),
      createdAt: String(r.created_at),
      createdBy: str(r.created_by),
      expiresAt: str(r.expires_at),
      revokedAt: str(r.revoked_at),
      lastViewedAt: str(r.last_viewed_at),
      views: Number(r.views ?? 0),
    };
  }

  /** A new read-only link to a dashboard; the plain token is returned once and never stored. */
  async createDashboardShare(s: { surveyId: string; dashboardId: string; label?: string | null; expiresAt?: string | null; createdBy?: string }): Promise<{ token: string; row: DashboardShareRow }> {
    await this.getSurveyRow(s.surveyId);
    if (s.label && s.label.length > 120) throw new StoreError("The label can be up to 120 characters");
    if (s.expiresAt && (Number.isNaN(Date.parse(s.expiresAt)) || Date.parse(s.expiresAt) <= Date.now())) throw new StoreError("expiresAt must be a future date");
    const token = `wxd_${randomBytes(24).toString("base64url")}`;
    const id = randomUUID();
    await this.db
      .insertInto("dashboard_shares")
      .values({
        id,
        token_hash: tokenHash(token),
        prefix: token.slice(0, 10),
        survey_id: s.surveyId,
        dashboard_id: s.dashboardId,
        label: s.label?.trim() || null,
        created_at: now(),
        created_by: s.createdBy ?? null,
        expires_at: s.expiresAt ? new Date(s.expiresAt).toISOString() : null,
        views: 0,
      })
      .execute();
    return { token, row: this.shareRow(await this.db.selectFrom("dashboard_shares").selectAll().where("id", "=", id).executeTakeFirstOrThrow()) };
  }

  async listDashboardShares(surveyId: string, opts: { dashboardId?: string; includeRevoked?: boolean } = {}): Promise<DashboardShareRow[]> {
    let qb = this.db.selectFrom("dashboard_shares").selectAll().where("survey_id", "=", surveyId);
    if (opts.dashboardId) qb = qb.where("dashboard_id", "=", opts.dashboardId);
    if (!opts.includeRevoked) qb = qb.where("revoked_at", "is", null);
    return (await qb.orderBy("created_at", "desc").execute()).map((r) => this.shareRow(r));
  }

  async revokeDashboardShare(id: string, surveyId?: string): Promise<DashboardShareRow> {
    let qb = this.db.updateTable("dashboard_shares").set({ revoked_at: now() }).where("id", "=", id).where("revoked_at", "is", null);
    if (surveyId) qb = qb.where("survey_id", "=", surveyId);
    const r = await qb.executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) throw new StoreError(`No active dashboard link '${id}'`, "not_found");
    return this.shareRow(await this.db.selectFrom("dashboard_shares").selectAll().where("id", "=", id).executeTakeFirstOrThrow());
  }

  /** The link's row when the token is valid (known, not revoked, not expired); counts the view. */
  async dashboardShare(token: string, opts: { count?: boolean } = {}): Promise<DashboardShareRow | null> {
    if (!/^wxd_[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
    const r = await this.db.selectFrom("dashboard_shares").selectAll().where("token_hash", "=", tokenHash(token)).executeTakeFirst();
    if (!r) return null;
    const row = this.shareRow(r);
    if (row.revokedAt || (row.expiresAt && row.expiresAt <= new Date().toISOString())) return null;
    if (opts.count !== false) await this.db.updateTable("dashboard_shares").set({ views: row.views + 1, last_viewed_at: new Date().toISOString() }).where("id", "=", row.id).execute();
    return row;
  }

  // -------------------------------------------------------------------------
  // Admin overview, health numbers and the audit log
  // -------------------------------------------------------------------------

  private async count(table: string, where?: (qb: any) => any): Promise<number> {
    let qb: any = this.db.selectFrom(table).select((eb: any) => eb.fn.countAll().as("n"));
    if (where) qb = where(qb);
    return Number((await qb.executeTakeFirst())?.n ?? 0);
  }

  /** Key numbers for the admin home page. */
  async overview(): Promise<AdminOverview> {
    const byStatus: Record<string, number> = { draft: 0, open: 0, closed: 0, archived: 0 };
    for (const r of await this.db.selectFrom("surveys").select((eb) => ["status", eb.fn.countAll().as("n")]).groupBy("status").execute()) byStatus[String(r.status)] = Number(r.n);
    const respByStatus: Record<string, number> = { partial: 0, complete: 0, screenout: 0, quota_full: 0 };
    for (const r of await this.db.selectFrom("responses").select((eb) => ["status", eb.fn.countAll().as("n")]).groupBy("status").execute()) respByStatus[String(r.status)] = Number(r.n);
    const since = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const top = await this.page(
      this.db
        .selectFrom("responses as r")
        .innerJoin("surveys as s", "s.id", "r.survey_id")
        .select((eb) => ["s.id", "s.title", "s.status", eb.fn.countAll().as("n")])
        .where("r.status", "=", "complete")
        .groupBy(["s.id", "s.title", "s.status"])
        .orderBy(sql`count(*)`, "desc")
        .orderBy("s.id"),
      5,
    ).execute();
    // Completes per day for the last 14 days (times are ISO text on every engine: the first 10 characters are the day).
    const recent = await this.db.selectFrom("responses").select("completed_at").where("status", "=", "complete").where("completed_at", ">=", since(14)).execute();
    const perDay: Record<string, number> = {};
    for (let i = 13; i >= 0; i--) perDay[since(i).slice(0, 10)] = 0;
    for (const r of recent) {
      const d = String(r.completed_at).slice(0, 10);
      if (d in perDay) perDay[d]!++;
    }
    return {
      surveys: { total: Object.values(byStatus).reduce((a, b) => a + b, 0), ...byStatus } as AdminOverview["surveys"],
      versions: await this.count("survey_versions"),
      responses: {
        total: Object.values(respByStatus).reduce((a, b) => a + b, 0),
        ...(respByStatus as Record<ResponseStatus, number>),
        last7Days: await this.count("responses", (qb) => qb.where("status", "=", "complete").where("completed_at", ">=", since(7))),
        last30Days: await this.count("responses", (qb) => qb.where("status", "=", "complete").where("completed_at", ">=", since(30))),
        perDay: Object.entries(perDay).map(([day, n]) => ({ day, n })),
      },
      emails: await this.queueStats(),
      contacts: await this.count("contacts"),
      suppressions: await this.count("suppressions"),
      users: await this.count("users"),
      mailAccounts: await this.count("mail_accounts"),
      tokens: await this.count("api_keys", (qb) => qb.where("revoked_at", "is", null)),
      topSurveys: top.map((r) => ({ id: String(r.id), title: String(r.title), status: String(r.status), completes: Number(r.n) })),
    };
  }

  /** Rows per table (system health). */
  async tableCounts(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const t of ["surveys", "survey_versions", "responses", "contacts", "lists", "campaigns", "email_queue", "suppressions", "users", "sessions", "api_keys", "audit_log", "settings", "survey_events"]) out[t] = await this.count(t);
    return out;
  }

  /** The audit log, newest first. search matches actor, action or target (case-insensitive). */
  async listAudit(opts: { actor?: string; action?: string; search?: string; since?: string; until?: string; limit?: number; offset?: number } = {}): Promise<{ total: number; entries: { id: number; at: string; actor: string; action: string; target: string | null; detail: unknown }[] }> {
    const base = () => {
      let qb = this.db.selectFrom("audit_log");
      if (opts.actor) qb = qb.where("actor", "=", opts.actor);
      if (opts.action) qb = qb.where("action", "=", opts.action);
      if (opts.since) qb = qb.where("at", ">=", opts.since);
      if (opts.until) qb = qb.where("at", "<", opts.until);
      const s = opts.search?.trim().toLowerCase().replace(/[%_]/g, "");
      if (s) qb = qb.where((eb) => eb.or(["actor", "action", "target"].map((c) => eb(sql`lower(${sql.ref(c)})`, "like", `%${s}%`))));
      return qb;
    };
    const total = Number((await base().select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n);
    const rows = await this.page(base().selectAll().orderBy("at", "desc").orderBy("id", "desc"), Math.min(opts.limit ?? 50, 500), opts.offset ?? 0).execute();
    return { total, entries: rows.map((r) => ({ id: Number(r.id), at: String(r.at), actor: String(r.actor), action: String(r.action), target: str(r.target), detail: parse(r.detail_json, null) })) };
  }

  /** Distinct actions in the audit log (for the filter list). */
  async auditActions(): Promise<string[]> {
    return (await this.db.selectFrom("audit_log").select("action").distinct().orderBy("action").execute()).map((r) => String(r.action));
  }

  // -------------------------------------------------------------------------
  // Media library and saved themes / design templates
  // -------------------------------------------------------------------------

  private mediaRow(r: Row): MediaRow {
    const id = String(r.id);
    const name = String(r.name);
    return {
      id,
      name,
      url: `/media/${id}/${encodeURIComponent(name)}`,
      mime: String(r.mime),
      size: Number(r.size),
      width: r.width === null || r.width === undefined ? null : Number(r.width),
      height: r.height === null || r.height === undefined ? null : Number(r.height),
      alt: str(r.alt),
      sha256: String(r.sha256),
      surveyId: str(r.survey_id),
      source: String(r.source),
      sourceUrl: str(r.source_url),
      createdAt: String(r.created_at),
      createdBy: str(r.created_by),
    };
  }

  /**
   * Add a picture to the media library after checking what it really is
   * (inspectImage) and its size (storage.maxImageMb). The same bytes twice
   * give the existing picture back (duplicate: true; a new alt text replaces an empty one).
   */
  async addMedia(m: { data: Buffer; name?: string; alt?: string; surveyId?: string; source: MediaSource; sourceUrl?: string; createdBy?: string }): Promise<MediaRow & { duplicate: boolean }> {
    const maxMb = Number(await this.setting("storage.maxImageMb")) || 5;
    if (m.data.length > maxMb * 1024 * 1024) throw new StoreError(`The picture is ${(m.data.length / 1024 / 1024).toFixed(1)} MB; the largest allowed is ${maxMb} MB (Admin > Settings > Storage).`, "invalid");
    let info;
    try {
      info = inspectImage(m.data);
    } catch (e) {
      if (e instanceof ImageError) throw new StoreError(e.message, "invalid");
      throw e;
    }
    if (m.alt !== undefined && m.alt.length > 1000) throw new StoreError("Alt text can have at most 1000 characters", "invalid");
    if (m.surveyId) await this.getSurveyRow(m.surveyId);
    const sha256 = createHash("sha256").update(m.data).digest("hex");
    const same = await this.db.selectFrom("media").select(MEDIA_COLS).where("sha256", "=", sha256).executeTakeFirst();
    if (same) {
      if (m.alt && !same.alt) await this.db.updateTable("media").set({ alt: m.alt }).where("id", "=", same.id).execute();
      return { ...(await this.getMedia(String(same.id))), duplicate: true };
    }
    // Ids are letters and digits only (no "_"), so they are safe inside LIKE patterns (mediaUsage).
    const id = `m${randomBytes(8).toString("hex")}`;
    await this.db
      .insertInto("media")
      .values({
        id,
        name: mediaFileName(m.name, info.ext),
        mime: info.mime,
        size: m.data.length,
        width: info.width,
        height: info.height,
        alt: m.alt ?? null,
        sha256,
        data_b64: m.data.toString("base64"),
        survey_id: m.surveyId ?? null,
        source: m.source,
        source_url: m.sourceUrl ? m.sourceUrl.slice(0, 2000) : null,
        created_at: now(),
        created_by: m.createdBy ?? null,
      })
      .execute();
    await this.audit(m.createdBy ?? "system", "upload_image", id, { name: m.name, size: m.data.length, mime: info.mime, source: m.source });
    return { ...(await this.getMedia(id)), duplicate: false };
  }

  async getMedia(id: string): Promise<MediaRow> {
    const r = await this.db.selectFrom("media").select(MEDIA_COLS).where("id", "=", id).executeTakeFirst();
    if (!r) throw new StoreError(`No picture '${id}' in the media library`, "not_found");
    return this.mediaRow(r);
  }

  /** A picture's bytes, for serving it. */
  async mediaData(id: string): Promise<{ row: MediaRow; data: Buffer }> {
    const r = await this.db.selectFrom("media").selectAll().where("id", "=", id).executeTakeFirst();
    if (!r) throw new StoreError(`No picture '${id}' in the media library`, "not_found");
    return { row: this.mediaRow(r), data: Buffer.from(String(r.data_b64), "base64") };
  }

  /** Newest first. search matches the name, alt text and id. */
  async listMedia(opts: { search?: string; surveyId?: string; limit?: number; offset?: number } = {}): Promise<{ total: number; items: MediaRow[] }> {
    const base = () => {
      let qb = this.db.selectFrom("media");
      if (opts.surveyId) qb = qb.where("survey_id", "=", opts.surveyId);
      const s = opts.search?.trim().toLowerCase().replace(/[%_\[\]]/g, "");
      if (s) qb = qb.where((eb) => eb.or(["name", "alt", "id"].map((c) => eb(sql`lower(${sql.ref(c)})`, "like", `%${s}%`))));
      return qb;
    };
    const total = Number((await base().select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n);
    const rows = await this.page(base().select(MEDIA_COLS).orderBy("created_at", "desc").orderBy("id"), Math.min(opts.limit ?? 50, 200), opts.offset ?? 0).execute();
    return { total, items: rows.map((r) => this.mediaRow(r)) };
  }

  async updateMedia(id: string, patch: { alt?: string | null; name?: string }, actor = "system"): Promise<MediaRow> {
    const row = await this.getMedia(id);
    if (patch.alt && patch.alt.length > 1000) throw new StoreError("Alt text can have at most 1000 characters", "invalid");
    const set: Record<string, unknown> = {};
    if (patch.alt !== undefined) set.alt = patch.alt;
    if (patch.name !== undefined) set.name = mediaFileName(patch.name, row.name.split(".").pop()!);
    if (Object.keys(set).length) await this.db.updateTable("media").set(set).where("id", "=", id).execute();
    await this.audit(actor, "update_media", id, patch);
    return this.getMedia(id);
  }

  /** Surveys whose draft or any published version shows this picture. */
  async mediaUsage(id: string): Promise<{ surveyId: string; title: string; draft: boolean; versions: number[] }[]> {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return [];
    const pattern = `%/media/${id}%`;
    const drafts = await this.db.selectFrom("surveys").select(["id", "title"]).where("draft_json", "like", pattern).execute();
    const versions = await this.db.selectFrom("survey_versions").select(["survey_id", "version"]).where("survey_json", "like", pattern).orderBy("survey_id").orderBy("version").execute();
    const out = new Map<string, { surveyId: string; title: string; draft: boolean; versions: number[] }>();
    for (const d of drafts) out.set(String(d.id), { surveyId: String(d.id), title: String(d.title), draft: true, versions: [] });
    for (const v of versions) {
      const sid = String(v.survey_id);
      if (!out.has(sid)) out.set(sid, { surveyId: sid, title: (await this.getSurveyRow(sid)).title, draft: false, versions: [] });
      out.get(sid)!.versions.push(Number(v.version));
    }
    return [...out.values()];
  }

  /** Delete a picture. Refused while a draft or a published version uses it, unless force (those surveys then show a broken picture). */
  async deleteMedia(id: string, opts: { force?: boolean; actor?: string } = {}): Promise<{ deleted: string; usedBy: { surveyId: string; draft: boolean; versions: number[] }[] }> {
    await this.getMedia(id);
    const usedBy = await this.mediaUsage(id);
    if (usedBy.length && !opts.force) {
      throw new StoreError(`The picture is still used by ${usedBy.map((u) => `${u.surveyId} (${[u.draft ? "draft" : "", ...u.versions.map((v) => `v${v}`)].filter(Boolean).join(", ")})`).join("; ")}. Replace it there first, or delete with force.`, "conflict", usedBy);
    }
    await this.db.deleteFrom("media").where("id", "=", id).execute();
    await this.audit(opts.actor ?? "system", "delete_media", id, { usedBy: usedBy.map((u) => u.surveyId), force: !!opts.force });
    return { deleted: id, usedBy };
  }

  private themeRow(r: Row): SavedThemeRow {
    return {
      id: String(r.id),
      kind: r.kind as "theme" | "template",
      name: String(r.name),
      description: str(r.description),
      data: parse(r.data_json, {}),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      createdBy: str(r.created_by),
    };
  }

  /** Save a theme (data = a survey theme) or a design template (data = { theme, welcome, endings, closedPage }). */
  async saveTheme(t: { kind: "theme" | "template"; name: string; description?: string; data: Record<string, unknown>; createdBy?: string }): Promise<SavedThemeRow> {
    const name = t.name.trim();
    if (!name || name.length > 200) throw new StoreError("Give a name of 1 to 200 characters", "invalid");
    if (await this.db.selectFrom("themes").select("id").where("kind", "=", t.kind).where("name", "=", name).executeTakeFirst()) throw new StoreError(`A ${t.kind} called '${name}' already exists: update it, or pick another name`, "conflict");
    const id = `${t.kind === "theme" ? "th" : "tpl"}${randomBytes(6).toString("hex")}`;
    const at = now();
    await this.db.insertInto("themes").values({ id, kind: t.kind, name, description: t.description ?? null, data_json: JSON.stringify(t.data), created_at: at, updated_at: at, created_by: t.createdBy ?? null }).execute();
    await this.audit(t.createdBy ?? "system", t.kind === "theme" ? "create_theme" : "save_design_template", id, { name });
    return this.getTheme(id);
  }

  async getTheme(id: string): Promise<SavedThemeRow> {
    const r = await this.db.selectFrom("themes").selectAll().where("id", "=", id).executeTakeFirst();
    if (!r) throw new StoreError(`No saved theme or template '${id}'`, "not_found");
    return this.themeRow(r);
  }

  async listThemes(kind?: "theme" | "template"): Promise<SavedThemeRow[]> {
    let qb = this.db.selectFrom("themes").selectAll();
    if (kind) qb = qb.where("kind", "=", kind);
    return (await qb.orderBy("name").orderBy("id").execute()).map((r) => this.themeRow(r));
  }

  async updateTheme(id: string, patch: { name?: string; description?: string | null; data?: Record<string, unknown> }, actor = "system"): Promise<SavedThemeRow> {
    const row = await this.getTheme(id);
    const set: Record<string, unknown> = { updated_at: now() };
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name || name.length > 200) throw new StoreError("Give a name of 1 to 200 characters", "invalid");
      const clash = await this.db.selectFrom("themes").select("id").where("kind", "=", row.kind).where("name", "=", name).where("id", "<>", id).executeTakeFirst();
      if (clash) throw new StoreError(`A ${row.kind} called '${name}' already exists`, "conflict");
      set.name = name;
    }
    if (patch.description !== undefined) set.description = patch.description;
    if (patch.data !== undefined) set.data_json = JSON.stringify(patch.data);
    await this.db.updateTable("themes").set(set).where("id", "=", id).execute();
    await this.audit(actor, row.kind === "theme" ? "update_theme" : "update_design_template", id, { name: patch.name, data: patch.data !== undefined });
    return this.getTheme(id);
  }

  async deleteTheme(id: string, actor = "system"): Promise<void> {
    const row = await this.getTheme(id);
    await this.db.deleteFrom("themes").where("id", "=", id).execute();
    await this.audit(actor, row.kind === "theme" ? "delete_theme" : "delete_design_template", id, { name: row.name });
  }
}
