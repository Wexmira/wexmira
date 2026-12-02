/**
 * Schema migrations, applied in order and recorded in schema_migrations.
 * Never edit a shipped migration: add a new one. Timestamps are ISO 8601 UTC
 * text, JSON columns are long text, ids are text (uuid or slug).
 *
 * Each migration has an `up` built with Kysely's schema builder, which runs on
 * every engine. Migrations 1 and 2 also keep the exact SQLite SQL they
 * shipped with, so SQLite databases made before the multi-engine change and
 * new ones have the same schema.
 */
import { sql, type ColumnDefinitionBuilder, type CreateTableBuilder, type Kysely } from "kysely";
import type { DialectName } from "./config.js";

export interface Migration {
  id: number;
  /** SQLite-only SQL (several statements). Used instead of `up` on SQLite when present. */
  sqlite?: string;
  up: (db: Kysely<any>, dialect: DialectName) => Promise<void>;
}

/** Column types per engine. MySQL and SQL Server cannot index unbounded text, so keys are varchar. */
export function columnTypes(d: DialectName) {
  const t = {
    sqlite: { id: "text", short: "text", long: "text" },
    postgres: { id: "text", short: "text", long: "text" },
    mysql: { id: "varchar(191)", short: "varchar(255)", long: "longtext" },
    mssql: { id: "nvarchar(200)", short: "nvarchar(255)", long: "nvarchar(max)" },
  }[d];
  return { id: sql.raw(t.id), short: sql.raw(t.short), long: sql.raw(t.long), int: sql.raw(d === "mssql" ? "int" : "integer") };
}

const inList = (col: string, values: string[]) => sql.raw(`${col} in (${values.map((v) => `'${v}'`).join(",")})`);
const nn = (c: ColumnDefinitionBuilder) => c.notNull();

/** Table options: MySQL/MariaDB get utf8mb4 with a case-insensitive collation (emails compare without case). */
function table(db: Kysely<any>, d: DialectName, name: string): CreateTableBuilder<string, never> {
  const b = db.schema.createTable(name);
  return d === "mysql" ? b.modifyEnd(sql`engine=InnoDB default charset=utf8mb4 collate=utf8mb4_unicode_ci`) : b;
}

const SQLITE_1 = `
CREATE TABLE surveys (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','closed','archived')),
  draft_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  published_version INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Every publish freezes the draft. Responses point at the version they answered.
CREATE TABLE survey_versions (
  survey_id TEXT NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  survey_json TEXT NOT NULL,
  published_at TEXT NOT NULL,
  note TEXT,
  PRIMARY KEY (survey_id, version)
);

CREATE TABLE responses (
  id TEXT PRIMARY KEY,
  survey_id TEXT NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('partial','complete','screenout','quota_full')),
  answers_json TEXT NOT NULL,
  other_json TEXT,
  hidden_json TEXT,
  variables_json TEXT,
  quotas_json TEXT,
  ending TEXT,
  language TEXT,
  contact_id TEXT,
  invite_id TEXT,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX responses_survey ON responses(survey_id, status);

-- Completed responses per quota (kept in step with responses inside one transaction).
CREATE TABLE quota_counts (
  survey_id TEXT NOT NULL,
  quota_id TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (survey_id, quota_id)
);

CREATE TABLE contacts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT,
  attributes_json TEXT,
  consent_source TEXT,
  consent_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE lists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE list_members (
  list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (list_id, contact_id)
);

-- Never email these addresses again (unsubscribe, hard bounce, complaint, manual).
CREATE TABLE suppressions (
  email TEXT PRIMARY KEY COLLATE NOCASE,
  reason TEXT NOT NULL CHECK (reason IN ('unsubscribe','bounce','complaint','manual')),
  scope TEXT NOT NULL DEFAULT 'all',
  detail TEXT,
  created_at TEXT NOT NULL
);

-- The user's own sending accounts. config_enc holds the encrypted credentials.
CREATE TABLE mail_accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  from_email TEXT NOT NULL,
  from_name TEXT,
  reply_to TEXT,
  config_enc TEXT NOT NULL,
  rate_per_minute INTEGER NOT NULL DEFAULT 20,
  daily_limit INTEGER,
  is_default INTEGER NOT NULL DEFAULT 0,
  verified_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE campaigns (
  id TEXT PRIMARY KEY,
  survey_id TEXT NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  list_id TEXT REFERENCES lists(id),
  account_id TEXT REFERENCES mail_accounts(id),
  subject TEXT NOT NULL,
  body_html TEXT NOT NULL,
  body_text TEXT,
  reminders_json TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','sending','paused','done','cancelled')),
  send_at TEXT,
  created_at TEXT NOT NULL
);

-- One row per email to send. The worker claims rows whose next_attempt_at has passed.
CREATE TABLE email_queue (
  id TEXT PRIMARY KEY,
  campaign_id TEXT REFERENCES campaigns(id) ON DELETE CASCADE,
  account_id TEXT REFERENCES mail_accounts(id),
  contact_id TEXT,
  to_email TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'invite' CHECK (kind IN ('invite','reminder','test','notification')),
  token TEXT NOT NULL UNIQUE,
  subject TEXT NOT NULL,
  body_html TEXT NOT NULL,
  body_text TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed','cancelled','suppressed','bounced')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  locked_until TEXT,
  last_error TEXT,
  provider_message_id TEXT,
  sent_at TEXT,
  opened_at TEXT,
  clicked_at TEXT,
  responded_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX email_queue_due ON email_queue(status, next_attempt_at);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL DEFAULT 'all',
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail_json TEXT
);
`;

/** Migration 1 for every engine: the same tables, columns and constraints as SQLITE_1. */
async function baseline(db: Kysely<any>, d: DialectName): Promise<void> {
  const T = columnTypes(d);
  const time = T.short;

  await table(db, d, "surveys")
    .addColumn("id", T.id, (c) => c.primaryKey())
    .addColumn("title", T.long, nn)
    .addColumn("status", T.short, (c) => c.notNull().defaultTo("draft").check(inList("status", ["draft", "open", "closed", "archived"])))
    .addColumn("draft_json", T.long, nn)
    .addColumn("revision", T.int, (c) => c.notNull().defaultTo(1))
    .addColumn("published_version", T.int)
    .addColumn("created_at", time, nn)
    .addColumn("updated_at", time, nn)
    .execute();

  await table(db, d, "survey_versions")
    .addColumn("survey_id", T.id, (c) => c.notNull().references("surveys.id").onDelete("cascade"))
    .addColumn("version", T.int, nn)
    .addColumn("survey_json", T.long, nn)
    .addColumn("published_at", time, nn)
    .addColumn("note", T.long)
    .addPrimaryKeyConstraint("survey_versions_pk", ["survey_id", "version"])
    .execute();

  await table(db, d, "responses")
    .addColumn("id", T.id, (c) => c.primaryKey())
    .addColumn("survey_id", T.id, (c) => c.notNull().references("surveys.id").onDelete("cascade"))
    .addColumn("version", T.int, nn)
    .addColumn("status", T.short, (c) => c.notNull().check(inList("status", ["partial", "complete", "screenout", "quota_full"])))
    .addColumn("answers_json", T.long, nn)
    .addColumn("other_json", T.long)
    .addColumn("hidden_json", T.long)
    .addColumn("variables_json", T.long)
    .addColumn("quotas_json", T.long)
    .addColumn("ending", T.id)
    .addColumn("language", T.short)
    .addColumn("contact_id", T.id)
    .addColumn("invite_id", T.short)
    .addColumn("started_at", time, nn)
    .addColumn("updated_at", time, nn)
    .addColumn("completed_at", time)
    .execute();
  await db.schema.createIndex("responses_survey").on("responses").columns(["survey_id", "status"]).execute();

  await table(db, d, "quota_counts")
    .addColumn("survey_id", T.id, nn)
    .addColumn("quota_id", T.id, nn)
    .addColumn("count", T.int, (c) => c.notNull().defaultTo(0))
    .addPrimaryKeyConstraint("quota_counts_pk", ["survey_id", "quota_id"])
    .execute();

  await table(db, d, "contacts")
    .addColumn("id", T.id, (c) => c.primaryKey())
    .addColumn("email", T.short, (c) => c.notNull().unique())
    .addColumn("name", T.short)
    .addColumn("attributes_json", T.long)
    .addColumn("consent_source", T.short)
    .addColumn("consent_at", time)
    .addColumn("created_at", time, nn)
    .execute();

  await table(db, d, "lists").addColumn("id", T.id, (c) => c.primaryKey()).addColumn("name", T.short, nn).addColumn("created_at", time, nn).execute();
  await table(db, d, "list_members")
    .addColumn("list_id", T.id, (c) => c.notNull().references("lists.id").onDelete("cascade"))
    .addColumn("contact_id", T.id, (c) => c.notNull().references("contacts.id").onDelete("cascade"))
    .addPrimaryKeyConstraint("list_members_pk", ["list_id", "contact_id"])
    .execute();

  await table(db, d, "suppressions")
    .addColumn("email", T.short, (c) => c.primaryKey())
    .addColumn("reason", T.short, (c) => c.notNull().check(inList("reason", ["unsubscribe", "bounce", "complaint", "manual"])))
    .addColumn("scope", T.short, (c) => c.notNull().defaultTo("all"))
    .addColumn("detail", T.long)
    .addColumn("created_at", time, nn)
    .execute();

  if (d === "postgres") {
    // PostgreSQL and CockroachDB compare text with case; the other engines use case-insensitive collations.
    await db.schema.createIndex("contacts_email_ci").on("contacts").unique().expression(sql`lower(email)`).execute();
    await db.schema.createIndex("suppressions_email_ci").on("suppressions").unique().expression(sql`lower(email)`).execute();
  }

  await table(db, d, "mail_accounts")
    .addColumn("id", T.id, (c) => c.primaryKey())
    .addColumn("name", T.short, nn)
    .addColumn("provider", T.short, nn)
    .addColumn("from_email", T.short, nn)
    .addColumn("from_name", T.short)
    .addColumn("reply_to", T.short)
    .addColumn("config_enc", T.long, nn)
    .addColumn("rate_per_minute", T.int, (c) => c.notNull().defaultTo(20))
    .addColumn("daily_limit", T.int)
    .addColumn("is_default", T.int, (c) => c.notNull().defaultTo(0))
    .addColumn("verified_at", time)
    .addColumn("created_at", time, nn)
    .execute();

  await table(db, d, "campaigns")
    .addColumn("id", T.id, (c) => c.primaryKey())
    .addColumn("survey_id", T.id, (c) => c.notNull().references("surveys.id").onDelete("cascade"))
    .addColumn("list_id", T.id, (c) => c.references("lists.id"))
    .addColumn("account_id", T.id, (c) => c.references("mail_accounts.id"))
    .addColumn("subject", T.long, nn)
    .addColumn("body_html", T.long, nn)
    .addColumn("body_text", T.long)
    .addColumn("reminders_json", T.long)
    .addColumn("status", T.short, (c) => c.notNull().defaultTo("draft").check(inList("status", ["draft", "scheduled", "sending", "paused", "done", "cancelled"])))
    .addColumn("send_at", time)
    .addColumn("created_at", time, nn)
    .execute();

  await table(db, d, "email_queue")
    .addColumn("id", T.id, (c) => c.primaryKey())
    .addColumn("campaign_id", T.id, (c) => c.references("campaigns.id").onDelete("cascade"))
    .addColumn("account_id", T.id, (c) => c.references("mail_accounts.id"))
    .addColumn("contact_id", T.id)
    .addColumn("to_email", T.short, nn)
    .addColumn("kind", T.short, (c) => c.notNull().defaultTo("invite").check(inList("kind", ["invite", "reminder", "test", "notification"])))
    .addColumn("token", T.id, (c) => c.notNull().unique())
    .addColumn("subject", T.long, nn)
    .addColumn("body_html", T.long, nn)
    .addColumn("body_text", T.long)
    .addColumn("status", T.short, (c) => c.notNull().defaultTo("queued").check(inList("status", ["queued", "sending", "sent", "failed", "cancelled", "suppressed", "bounced"])))
    .addColumn("attempts", T.int, (c) => c.notNull().defaultTo(0))
    .addColumn("next_attempt_at", time, nn)
    .addColumn("locked_until", time)
    .addColumn("last_error", T.long)
    .addColumn("provider_message_id", T.short)
    .addColumn("sent_at", time)
    .addColumn("opened_at", time)
    .addColumn("clicked_at", time)
    .addColumn("responded_at", time)
    .addColumn("created_at", time, nn)
    .execute();
  await db.schema.createIndex("email_queue_due").on("email_queue").columns(["status", "next_attempt_at"]).execute();

  await table(db, d, "api_keys")
    .addColumn("id", T.id, (c) => c.primaryKey())
    .addColumn("name", T.short, nn)
    .addColumn("key_hash", T.id, (c) => c.notNull().unique())
    .addColumn("scopes", T.short, (c) => c.notNull().defaultTo("all"))
    .addColumn("created_at", time, nn)
    .addColumn("last_used_at", time)
    .execute();

  const audit = table(db, d, "audit_log");
  await (d === "postgres"
    ? audit.addColumn("id", "serial", (c) => c.primaryKey())
    : d === "mssql"
      ? audit.addColumn("id", T.int, (c) => c.identity().primaryKey())
      : audit.addColumn("id", T.int, (c) => c.autoIncrement().primaryKey()))
    .addColumn("at", time, nn)
    .addColumn("actor", T.short, nn)
    .addColumn("action", T.short, nn)
    .addColumn("target", T.long)
    .addColumn("detail_json", T.long)
    .execute();
}

export const MIGRATIONS: Migration[] = [
  { id: 1, sqlite: SQLITE_1, up: baseline },
  {
    id: 2,
    // M1: comment boxes (allowComment) and per-response metadata (quiz score, randomisation seed, timings).
    sqlite: `
ALTER TABLE responses ADD COLUMN comments_json TEXT;
ALTER TABLE responses ADD COLUMN meta_json TEXT;
`,
    up: async (db, d) => {
      const T = columnTypes(d);
      // SQL Server writes "ADD col", not "ADD COLUMN col".
      if (d === "mssql") return void (await sql`alter table responses add comments_json ${T.long}, meta_json ${T.long}`.execute(db));
      await db.schema.alterTable("responses").addColumn("comments_json", T.long).execute();
      await db.schema.alterTable("responses").addColumn("meta_json", T.long).execute();
    },
  },
  {
    id: 3,
    // Web UI: local users with a role, and sign-in sessions (only a hash of the session token is stored).
    // Emails are stored lower-case, so the unique key is case-insensitive on every engine.
    up: async (db, d) => {
      const T = columnTypes(d);
      await table(db, d, "users")
        .addColumn("id", T.id, (c) => c.primaryKey())
        .addColumn("email", T.short, (c) => c.notNull().unique())
        .addColumn("name", T.short)
        .addColumn("role", T.short, (c) => c.notNull().check(inList("role", ["admin", "editor", "viewer"])))
        .addColumn("password_hash", T.short, nn)
        .addColumn("disabled", T.int, (c) => c.notNull().defaultTo(0))
        .addColumn("created_at", T.short, nn)
        .addColumn("last_login_at", T.short)
        .execute();
      await table(db, d, "sessions")
        .addColumn("id", T.id, (c) => c.primaryKey())
        .addColumn("user_id", T.id, (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("created_at", T.short, nn)
        .addColumn("expires_at", T.short, nn)
        .execute();
      await db.schema.createIndex("sessions_user").on("sessions").column("user_id").execute();
    },
  },
  {
    id: 4,
    // Personal survey links handed out without email (SMS, chat, print): one token per contact, like an email invitation.
    up: async (db, d) => {
      const T = columnTypes(d);
      await table(db, d, "survey_links")
        .addColumn("token", T.id, (c) => c.primaryKey())
        .addColumn("survey_id", T.id, (c) => c.notNull().references("surveys.id").onDelete("cascade"))
        .addColumn("contact_id", T.id)
        .addColumn("label", T.short)
        .addColumn("created_at", T.short, nn)
        .addColumn("responded_at", T.short)
        .execute();
      await db.schema.createIndex("survey_links_survey").on("survey_links").columns(["survey_id", "contact_id"]).execute();
    },
  },
  {
    id: 5,
    // Admin dashboard and survey versioning: instance settings, who published each version and how the live
    // version changed (publish, switch, restore, unpublish), explicit "Save draft" checkpoints, and API keys /
    // MCP access tokens with a role, a kind, an expiry and revocation.
    up: async (db, d) => {
      const T = columnTypes(d);
      await table(db, d, "settings")
        .addColumn("setting_key", T.id, (c) => c.primaryKey())
        .addColumn("value_json", T.long)
        .addColumn("updated_at", T.short, nn)
        .addColumn("updated_by", T.short)
        .execute();
      await table(db, d, "survey_events")
        .addColumn("id", T.id, (c) => c.primaryKey())
        .addColumn("survey_id", T.id, (c) => c.notNull().references("surveys.id").onDelete("cascade"))
        .addColumn("at", T.short, nn)
        .addColumn("actor", T.short, nn)
        .addColumn("action", T.short, nn)
        .addColumn("version", T.int)
        .addColumn("from_version", T.int)
        .addColumn("note", T.long)
        .execute();
      await db.schema.createIndex("survey_events_survey").on("survey_events").columns(["survey_id", "at"]).execute();
      await addColumns(db, d, "survey_versions", [
        ["published_by", T.short],
        ["source", T.short],
      ]);
      await addColumns(db, d, "surveys", [
        ["draft_saved_at", T.short],
        ["draft_saved_revision", T.int],
        ["draft_note", T.long],
      ]);
      await addColumns(db, d, "api_keys", [
        ["role", T.short],
        ["kind", T.short],
        ["prefix", T.short],
        ["created_by", T.short],
        ["expires_at", T.short],
        ["revoked_at", T.short],
      ]);
      await db.schema.createIndex("responses_version").on("responses").columns(["survey_id", "version"]).execute();
    },
  },
  {
    id: 6,
    // Survey look: the media library (pictures kept in the database as base64 text, so every engine, backup and
    // copy carries them) and saved themes and design templates.
    up: async (db, d) => {
      const T = columnTypes(d);
      await table(db, d, "media")
        .addColumn("id", T.id, (c) => c.primaryKey())
        .addColumn("name", T.short, nn)
        .addColumn("mime", T.short, nn)
        .addColumn("size", T.int, nn)
        .addColumn("width", T.int)
        .addColumn("height", T.int)
        .addColumn("alt", T.long)
        .addColumn("sha256", T.short, nn)
        .addColumn("data_b64", T.long, nn)
        .addColumn("survey_id", T.id)
        .addColumn("source", T.short, nn)
        .addColumn("source_url", T.long)
        .addColumn("created_at", T.short, nn)
        .addColumn("created_by", T.short)
        .execute();
      await db.schema.createIndex("media_sha").on("media").column("sha256").execute();
      await table(db, d, "themes")
        .addColumn("id", T.id, (c) => c.primaryKey())
        .addColumn("kind", T.short, (c) => c.notNull().check(inList("kind", ["theme", "template"])))
        .addColumn("name", T.short, nn)
        .addColumn("description", T.long)
        .addColumn("data_json", T.long, nn)
        .addColumn("created_at", T.short, nn)
        .addColumn("updated_at", T.short, nn)
        .addColumn("created_by", T.short)
        .execute();
    },
  },
  {
    id: 7,
    // Read-only links to a saved dashboard (the token itself is never stored, only its SHA-256 hash).
    up: async (db, d) => {
      const T = columnTypes(d);
      await table(db, d, "dashboard_shares")
        .addColumn("id", T.id, (c) => c.primaryKey())
        .addColumn("token_hash", T.id, nn)
        .addColumn("prefix", T.short)
        .addColumn("survey_id", T.id, (c) => c.notNull().references("surveys.id").onDelete("cascade"))
        .addColumn("dashboard_id", T.id, nn)
        .addColumn("label", T.short)
        .addColumn("created_at", T.short, nn)
        .addColumn("created_by", T.short)
        .addColumn("expires_at", T.short)
        .addColumn("revoked_at", T.short)
        .addColumn("last_viewed_at", T.short)
        .addColumn("views", T.int)
        .execute();
      await db.schema.createIndex("dashboard_shares_token").on("dashboard_shares").column("token_hash").unique().execute();
      await db.schema.createIndex("dashboard_shares_survey").on("dashboard_shares").columns(["survey_id", "dashboard_id"]).execute();
    },
  },
  {
    id: 8,
    // GDPR: consent records, data subject requests, the erasure ledger (replayed after restores), keyed-hash
    // suppressions that survive erasure, the breach register, retention runs, export files, data-flow notes and
    // per-survey access. Responses and contacts can be restricted; responses can keep an IP/user agent (opt-in),
    // a privacy receipt hash, a keyed hash of the respondent's email and encrypted answers. Users get a
    // personal-data permission, the privacy-officer flag and TOTP; the audit log becomes a hash chain.
    up: async (db, d) => {
      const T = columnTypes(d);
      const time = T.short;
      await table(db, d, "consent_records")
        .addColumn("id", T.id, (c) => c.primaryKey())
        .addColumn("survey_id", T.id)
        .addColumn("survey_version", T.int)
        .addColumn("response_id", T.id)
        .addColumn("contact_id", T.id)
        .addColumn("subject_hash", T.id)
        .addColumn("item_id", T.id, nn)
        .addColumn("purpose_id", T.id)
        .addColumn("granted", T.int, nn)
        .addColumn("policy_version", T.short)
        .addColumn("notice_sha256", T.short)
        .addColumn("language", T.short)
        .addColumn("source", T.short, nn)
        .addColumn("created_at", time, nn)
        .addColumn("withdrawn_at", time)
        .addColumn("withdrawal_channel", T.short)
        .execute();
      await db.schema.createIndex("consent_records_response").on("consent_records").column("response_id").execute();
      await db.schema.createIndex("consent_records_subject").on("consent_records").column("subject_hash").execute();
      await table(db, d, "subject_requests")
        .addColumn("id", T.id, (c) => c.primaryKey())
        .addColumn("type", T.short, nn)
        .addColumn("status", T.short, nn)
        .addColumn("subject_email", T.short)
        .addColumn("subject_hash", T.id)
        .addColumn("subject_refs_json", T.long)
        .addColumn("received_at", time, nn)
        .addColumn("due_at", time, nn)
        .addColumn("extended_until", time)
        .addColumn("extension_reason", T.long)
        .addColumn("verification_json", T.long)
        .addColumn("handled_by", T.short)
        .addColumn("closed_at", time)
        .addColumn("refusal_reason", T.long)
        .addColumn("notes", T.long)
        .addColumn("result_json", T.long)
        .addColumn("created_by", T.short)
        .addColumn("updated_at", time, nn)
        .execute();
      await db.schema.createIndex("subject_requests_subject").on("subject_requests").column("subject_hash").execute();
      await table(db, d, "erasure_ledger")
        .addColumn("id", T.id, (c) => c.primaryKey())
        .addColumn("kind", T.short, nn)
        .addColumn("key_hash", T.id, nn)
        .addColumn("request_id", T.id)
        .addColumn("erased_at", time, nn)
        .execute();
      await db.schema.createIndex("erasure_ledger_key").on("erasure_ledger").columns(["kind", "key_hash"]).execute();
      await table(db, d, "suppression_hashes")
        .addColumn("hash", T.id, (c) => c.primaryKey())
        .addColumn("reason", T.short, nn)
        .addColumn("scope", T.short, (c) => c.notNull().defaultTo("all"))
        .addColumn("created_at", time, nn)
        .execute();
      await table(db, d, "breaches")
        .addColumn("id", T.id, (c) => c.primaryKey())
        .addColumn("title", T.short, nn)
        .addColumn("description", T.long)
        .addColumn("status", T.short, nn)
        .addColumn("detected_at", time, nn)
        .addColumn("aware_at", time, nn)
        .addColumn("deadline_at", time, nn)
        .addColumn("risk", T.short)
        .addColumn("data_json", T.long)
        .addColumn("subjects_estimate", T.int)
        .addColumn("consequences", T.long)
        .addColumn("measures", T.long)
        .addColumn("decision", T.long)
        .addColumn("authority_notified_at", time)
        .addColumn("subjects_notified_at", time)
        .addColumn("created_by", T.short)
        .addColumn("updated_at", time, nn)
        .execute();
      await table(db, d, "retention_runs")
        .addColumn("id", T.id, (c) => c.primaryKey())
        .addColumn("at", time, nn)
        .addColumn("actor", T.short, nn)
        .addColumn("dry_run", T.int, nn)
        .addColumn("counts_json", T.long, nn)
        .execute();
      await table(db, d, "export_files")
        .addColumn("id", T.id, (c) => c.primaryKey())
        .addColumn("path", T.long, nn)
        .addColumn("survey_id", T.id)
        .addColumn("kind", T.short, nn)
        .addColumn("rows_count", T.int)
        .addColumn("personal", T.int)
        .addColumn("created_at", time, nn)
        .addColumn("created_by", T.short)
        .addColumn("deleted_at", time)
        .execute();
      await table(db, d, "data_flows")
        .addColumn("id", T.id, (c) => c.primaryKey())
        .addColumn("country", T.short)
        .addColumn("safeguard", T.long)
        .addColumn("processor", T.short)
        .addColumn("dpa", T.short)
        .addColumn("notes", T.long)
        .addColumn("updated_at", time, nn)
        .addColumn("updated_by", T.short)
        .execute();
      await table(db, d, "survey_access")
        .addColumn("survey_id", T.id, (c) => c.notNull().references("surveys.id").onDelete("cascade"))
        .addColumn("user_id", T.id, (c) => c.notNull().references("users.id").onDelete("cascade"))
        .addColumn("access", T.short, nn)
        .addColumn("created_at", time, nn)
        .addPrimaryKeyConstraint("survey_access_pk", ["survey_id", "user_id"])
        .execute();
      await addColumns(db, d, "responses", [
        ["restricted_at", T.short],
        ["ip", T.short],
        ["user_agent", T.long],
        ["receipt_hash", T.id],
        ["subject_hash", T.id],
        ["sealed_json", T.long],
      ]);
      await db.schema.createIndex("responses_receipt").on("responses").column("receipt_hash").execute();
      await db.schema.createIndex("responses_subject").on("responses").column("subject_hash").execute();
      await addColumns(db, d, "contacts", [
        ["restricted_at", T.short],
        ["lawful_basis", T.short],
        ["consent_text_version", T.short],
        ["legal_hold", T.int],
      ]);
      await addColumns(db, d, "users", [
        ["personal_data", T.short],
        ["privacy_officer", T.int],
        ["totp_secret_enc", T.long],
        ["totp_enabled", T.int],
        ["recovery_json", T.long],
      ]);
      await addColumns(db, d, "audit_log", [
        ["actor_type", T.short],
        ["content_hash", T.short],
        ["prev_hash", T.short],
        ["hash", T.short],
        ["redacted", T.int],
      ]);
      await addColumns(db, d, "api_keys", [
        ["personal_data", T.short],
        ["survey_ids", T.long],
      ]);
      await addColumns(db, d, "campaigns", [["kind", T.short]]);
    },
  },
];

/** Add nullable columns (SQL Server writes "ADD col" in one statement; the others one ALTER per column). */
async function addColumns(db: Kysely<any>, d: DialectName, name: string, cols: [string, ReturnType<typeof columnTypes>["long"]][]): Promise<void> {
  if (d === "mssql") return void (await sql`alter table ${sql.table(name)} add ${sql.join(cols.map(([c, t]) => sql`${sql.ref(c)} ${t}`))}`.execute(db));
  for (const [c, t] of cols) await db.schema.alterTable(name).addColumn(c, t).execute();
}

/** Split a multi-statement SQLite script (no semicolons inside strings or comments here). */
export function splitSql(script: string): string[] {
  return script
    .split(/;\s*\n/)
    .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
    .filter(Boolean);
}
