/**
 * Schema migrations, applied in order and recorded in schema_migrations.
 * Never edit a shipped migration: add a new one. Timestamps are ISO 8601 UTC
 * text, JSON columns are TEXT, ids are text (uuid or slug).
 */
export const MIGRATIONS: { id: number; sql: string }[] = [
  {
    id: 1,
    sql: `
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
`,
  },
  {
    id: 2,
    sql: `
-- M1: comment boxes (allowComment) and per-response metadata (quiz score, randomisation seed, timings).
ALTER TABLE responses ADD COLUMN comments_json TEXT;
ALTER TABLE responses ADD COLUMN meta_json TEXT;
`,
  },
];
