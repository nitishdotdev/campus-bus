-- Operator-issued enrollment authorizations for platform MFA. Additive only.
-- The migration runner wraps this file in a transaction.

-- A password alone must never start authenticator enrollment. The operator CLI issues a random, short-lived,
-- single-use code bound to one administrator account. Only its SHA-256 hash is stored. The code is shown once.
CREATE TABLE platform_enrollment_authorizations (
  token_hash TEXT PRIMARY KEY CHECK (char_length(token_hash) = 64),
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);

-- At most one open authorization per account, so reissuing replaces the earlier code.
CREATE UNIQUE INDEX platform_enrollment_one_open_idx ON platform_enrollment_authorizations (user_id) WHERE consumed_at IS NULL;
CREATE INDEX platform_enrollment_expiry_idx ON platform_enrollment_authorizations (expires_at);
