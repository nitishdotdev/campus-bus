-- Platform session timeouts (additive).
-- last_active_at: refreshed only by user-driven platform requests, never by background polling or sockets.
-- absolute_expires_at: hard upper bound for platform sessions, set at sign-in and never extended.
ALTER TABLE sessions
  ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS absolute_expires_at TIMESTAMPTZ;

UPDATE sessions
   SET absolute_expires_at = LEAST(expires_at, created_at + interval '8 hours')
 WHERE scope = 'platform' AND absolute_expires_at IS NULL;

ALTER TABLE sessions
  ADD CONSTRAINT sessions_platform_absolute_required
  CHECK (scope <> 'platform' OR absolute_expires_at IS NOT NULL) NOT VALID;
ALTER TABLE sessions VALIDATE CONSTRAINT sessions_platform_absolute_required;

CREATE INDEX IF NOT EXISTS sessions_platform_idle_idx ON sessions (last_active_at) WHERE scope = 'platform' AND revoked_at IS NULL;
