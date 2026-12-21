-- Break-glass admin account (set up by `npm run setup`, never by the UI) and a third kind of session for it.
-- Turnstile keys live in `settings`, so they need no table.

-- SQLite cannot change a CHECK constraint, so the sessions table is rebuilt.
CREATE TABLE sessions_new (
  id_hash      TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('sso','bootstrap','breakglass')),
  created_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at   TEXT NOT NULL
);
INSERT INTO sessions_new SELECT id_hash, user_id, kind, created_at, last_seen_at, expires_at FROM sessions;
DROP TABLE sessions;
ALTER TABLE sessions_new RENAME TO sessions;
CREATE INDEX sessions_user ON sessions(user_id);

-- 1 = the break-glass identity. It is hidden from the Admins list and cannot be edited there.
ALTER TABLE admin_users ADD COLUMN breakglass INTEGER NOT NULL DEFAULT 0;

-- Exactly one row. Only hashes and an encrypted TOTP secret: nothing here lets anyone sign in.
CREATE TABLE breakglass (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  user_id        TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  pw_hash        TEXT NOT NULL,              -- pbkdf2$<iterations>$<salt b64url>$<hash b64url>
  totp_enc       TEXT NOT NULL,              -- AES-256-GCM, same format as encrypted settings, AAD "breakglass.totp"
  totp_last_step INTEGER NOT NULL DEFAULT 0, -- a code can be used once: its 30-second step must be newer than this
  failed         INTEGER NOT NULL DEFAULT 0,
  locked_until   TEXT,
  created_at     TEXT NOT NULL,
  last_used_at   TEXT
);

-- Single-use recovery keys (a stand-in for the authenticator code). Only SHA-256 of each key is kept.
CREATE TABLE breakglass_keys (
  hash    TEXT PRIMARY KEY,
  used_at TEXT
);
