-- The setup token is gone, and the break-glass authenticator is registered in the UI at first sign-in instead of by `npm run setup`.

-- sessions: no more 'bootstrap'; 'enrol' is a short session that may only register the authenticator.
CREATE TABLE sessions_new (
  id_hash      TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL CHECK (kind IN ('sso','breakglass','enrol')),
  created_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at   TEXT NOT NULL
);
INSERT INTO sessions_new SELECT id_hash, user_id, kind, created_at, last_seen_at, expires_at FROM sessions WHERE kind IN ('sso','breakglass');
DROP TABLE sessions;
ALTER TABLE sessions_new RENAME TO sessions;
CREATE INDEX sessions_user ON sessions(user_id);

-- breakglass: a username, and an authenticator secret that is NULL until it is registered in the UI.
CREATE TABLE breakglass_new (
  id               INTEGER PRIMARY KEY CHECK (id = 1),
  user_id          TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  username         TEXT NOT NULL DEFAULT 'break-glass',
  pw_hash          TEXT NOT NULL,
  totp_enc         TEXT,                     -- NULL = authenticator not registered yet
  totp_last_step   INTEGER NOT NULL DEFAULT 0,
  pending_totp_enc TEXT,                     -- secret shown on screen, not live until a code from it is confirmed
  pending_at       TEXT,
  enrolled_at      TEXT,
  failed           INTEGER NOT NULL DEFAULT 0,
  locked_until     TEXT,
  created_at       TEXT NOT NULL,
  last_used_at     TEXT
);
INSERT INTO breakglass_new (id, user_id, username, pw_hash, totp_enc, totp_last_step, enrolled_at, failed, locked_until, created_at, last_used_at)
  SELECT id, user_id, 'break-glass', pw_hash, totp_enc, totp_last_step, created_at, failed, locked_until, created_at, last_used_at FROM breakglass;
DROP TABLE breakglass;
ALTER TABLE breakglass_new RENAME TO breakglass;

DELETE FROM settings WHERE key = 'bootstrap_done';
