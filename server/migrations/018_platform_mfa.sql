-- Platform MFA (TOTP) and recovery codes. Additive only.
-- The migration runner wraps this file in a transaction.

-- One authenticator per platform administrator. secret_sealed is AES-256-GCM ciphertext under the runtime
-- PLATFORM_MFA_KEY. It is never plaintext in the database. A factor is pending until verified_at is set.
-- last_used_step records the most recent accepted TOTP time step, which blocks replay of the same code.
CREATE TABLE platform_mfa_factors (
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  secret_sealed TEXT NOT NULL CHECK (char_length(secret_sealed) BETWEEN 1 AND 512),
  verified_at TIMESTAMPTZ,
  last_used_step BIGINT CHECK (last_used_step IS NULL OR last_used_step >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Recovery codes are stored only as keyed hashes. A used code keeps its row with used_at set.
CREATE TABLE platform_recovery_codes (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL CHECK (char_length(code_hash) = 64),
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, code_hash)
);
CREATE INDEX platform_recovery_codes_unused_idx ON platform_recovery_codes (user_id) WHERE used_at IS NULL;

-- Short-lived, single-use challenges issued after the password step. Only a hash of the token is stored.
-- A challenge is never a session. The session is issued only after the factor is verified.
CREATE TABLE platform_mfa_challenges (
  token_hash TEXT PRIMARY KEY CHECK (char_length(token_hash) = 64),
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('enroll', 'verify')),
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX platform_mfa_challenges_user_idx ON platform_mfa_challenges (user_id);
CREATE INDEX platform_mfa_challenges_expiry_idx ON platform_mfa_challenges (expires_at);
