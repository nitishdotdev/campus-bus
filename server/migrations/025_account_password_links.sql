ALTER TABLE users ADD COLUMN recovery_email_verified_address TEXT;
ALTER TABLE users ADD COLUMN password_setup_pending BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE account_password_links (
  token_hash TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('setup', 'reset', 'verify')),
  email TEXT NOT NULL,
  user_updated_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  UNIQUE (user_id, purpose)
);
CREATE INDEX account_password_links_expiry_idx ON account_password_links (expires_at);
