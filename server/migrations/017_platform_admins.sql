-- Platform administration as a capability on an existing account (approved Option A).
-- Additive only: no user, college, role, password hash, foreign key or historical row is changed.
-- The migration runner wraps this file in a transaction.

-- Explicit platform grants. An active grant has revoked_at IS NULL. A grant references the
-- existing user ID, so the account keeps its college membership, role and history.
-- Changes are made only by the operator CLI (server/src/cli/platform-admin.ts) and are audited.
CREATE TABLE platform_admins (
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  CHECK (revoked_at IS NULL OR revoked_at >= granted_at)
);
CREATE INDEX platform_admins_active_idx ON platform_admins (user_id) WHERE revoked_at IS NULL;

-- Every session has a scope. Existing sessions are college sessions. A platform session is issued
-- only by the Super Admin sign-in after an active grant is verified.
ALTER TABLE sessions ADD COLUMN scope TEXT NOT NULL DEFAULT 'college' CHECK (scope IN ('college', 'platform'));

-- Time of the most recent password re-entry on this session, used for step-up authentication.
ALTER TABLE sessions ADD COLUMN reauthenticated_at TIMESTAMPTZ;

-- Platform-level audit records have no college. They are stored with an explicit NULL, never the
-- existing-campus fallback. Tenant views filter on college_id, so college administrators cannot see them.
-- Existing rows keep their college.
ALTER TABLE audit_events ALTER COLUMN college_id DROP NOT NULL;
