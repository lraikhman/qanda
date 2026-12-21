-- Emailed one-time code for people opening a questionnaire link, and colleagues they invite to help answer it.

ALTER TABLE assessments ADD COLUMN require_code INTEGER NOT NULL DEFAULT 1;
ALTER TABLE answers ADD COLUMN updated_by TEXT NOT NULL DEFAULT '';

-- A colleague invited by a respondent. Own link and own emailed code, but answers are the respondent's shared set.
CREATE TABLE collaborators (
  id            TEXT PRIMARY KEY,
  respondent_id TEXT NOT NULL REFERENCES respondents(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,               -- lower case
  token_hash    TEXT NOT NULL UNIQUE,
  invited_at    TEXT NOT NULL,
  last_sent_at  TEXT,
  opened_at     TEXT,
  revoked_at    TEXT
);
CREATE INDEX collaborators_respondent ON collaborators(respondent_id);

-- At most one live code per person (respondent or collaborator id). Only a keyed hash of the code is stored.
CREATE TABLE respondent_codes (
  person_id    TEXT PRIMARY KEY,
  code_hash    TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  sent_at      TEXT NOT NULL,
  window_start TEXT NOT NULL,
  sent_count   INTEGER NOT NULL DEFAULT 1
);

-- Bearer session after a correct code. Sent as a header (respondent pages use no cookies). Only a hash is stored.
CREATE TABLE respondent_sessions (
  id_hash    TEXT PRIMARY KEY,
  person_id  TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX respondent_sessions_person ON respondent_sessions(person_id);
