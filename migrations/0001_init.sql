-- Q&A schema. Never edit a shipped migration; add a new one.

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  encrypted  INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- The people allowed into the admin. Specific users only: signing in with Microsoft is not enough.
CREATE TABLE admin_users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,        -- lower case
  name          TEXT NOT NULL DEFAULT '',
  oid           TEXT,                        -- Entra object id, pinned on first sign-in
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  last_login_at TEXT
);

-- Only a hash of the session id is stored.
CREATE TABLE sessions (
  id_hash      TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('sso','bootstrap')),
  created_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at   TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE oidc_states (
  state      TEXT PRIMARY KEY,
  nonce      TEXT NOT NULL,
  verifier   TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE templates (
  id         TEXT PRIMARY KEY,
  slug       TEXT NOT NULL,
  version    INTEGER NOT NULL,
  title      TEXT NOT NULL,
  definition TEXT NOT NULL,                  -- JSON, see src/template.ts
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  UNIQUE (slug, version)
);

CREATE TABLE assessments (
  id              TEXT PRIMARY KEY,
  template_id     TEXT NOT NULL REFERENCES templates(id),
  title           TEXT NOT NULL,
  client_name     TEXT NOT NULL,
  assessor_name   TEXT NOT NULL DEFAULT '',
  assessment_date TEXT,                      -- yyyy-mm-dd
  due_date        TEXT,                      -- yyyy-mm-dd
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  notes           TEXT NOT NULL DEFAULT '',  -- shown to the client in the invitation and on the form
  outcome         TEXT NOT NULL DEFAULT '',  -- assessment outcome / exclusions (assessor only)
  created_by      TEXT NOT NULL,             -- admin user id
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

-- One row per person invited. Each has their own link and their own answers.
CREATE TABLE respondents (
  id           TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  email        TEXT NOT NULL,                -- lower case
  token_hash   TEXT NOT NULL UNIQUE,         -- sha-256 of the link token; the token itself is never stored
  sections     TEXT,                         -- JSON array of section ids this person answers; null = all
  status       TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','in_progress','submitted')),
  invited_at   TEXT NOT NULL,
  last_sent_at TEXT,
  opened_at    TEXT,
  submitted_at TEXT,
  revoked_at   TEXT
);
CREATE INDEX respondents_assessment ON respondents(assessment_id);

CREATE TABLE answers (
  respondent_id TEXT NOT NULL REFERENCES respondents(id) ON DELETE CASCADE,
  question_id   TEXT NOT NULL,
  answer        TEXT,                        -- a value from the template's answer scale, or null
  evidence      TEXT NOT NULL DEFAULT '',
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (respondent_id, question_id)
);

-- Section 10 of the questionnaire: written by the assessor, never shown to the client.
CREATE TABLE findings (
  id            TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  question_id   TEXT,
  finding       TEXT NOT NULL DEFAULT '',
  risk          TEXT NOT NULL DEFAULT '',
  priority      TEXT NOT NULL DEFAULT '',
  action_owner  TEXT NOT NULL DEFAULT '',
  due           TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT '',
  sort          INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX findings_assessment ON findings(assessment_id);

CREATE TABLE events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  at            TEXT NOT NULL,
  actor         TEXT NOT NULL,               -- admin email, respondent name, or 'system'
  assessment_id TEXT,
  kind          TEXT NOT NULL,
  detail        TEXT NOT NULL DEFAULT ''
);
CREATE INDEX events_assessment ON events(assessment_id, id);

CREATE TABLE email_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  at            TEXT NOT NULL,
  assessment_id TEXT,
  respondent_id TEXT,
  to_email      TEXT NOT NULL,
  kind          TEXT NOT NULL,
  ok            INTEGER NOT NULL,
  error         TEXT NOT NULL DEFAULT ''
);
CREATE INDEX email_log_assessment ON email_log(assessment_id, id);
