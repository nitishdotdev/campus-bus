CREATE TABLE password_recovery (
  identity_hash TEXT PRIMARY KEY,
  user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
  user_updated_at TIMESTAMPTZ,
  challenge_nonce TEXT,
  code_hash TEXT,
  code_expires_at TIMESTAMPTZ,
  incorrect_attempts SMALLINT NOT NULL DEFAULT 0 CHECK (incorrect_attempts BETWEEN 0 AND 5),
  reset_hash TEXT UNIQUE,
  reset_expires_at TIMESTAMPTZ,
  window_started_at TIMESTAMPTZ NOT NULL,
  issued_count SMALLINT NOT NULL CHECK (issued_count BETWEEN 1 AND 5),
  last_issued_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX password_recovery_user_idx ON password_recovery (user_id);
CREATE INDEX password_recovery_age_idx ON password_recovery (last_issued_at);
