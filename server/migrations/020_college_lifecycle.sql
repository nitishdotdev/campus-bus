-- College lifecycle: active, suspended and archived. Additive only.
-- The migration runner wraps this file in a transaction.
-- Existing colleges default to 'active', so every current college keeps working unchanged.

ALTER TABLE colleges
  ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  -- The reason for the current suspension or archival. Cleared on reactivation. The full history is in audit_events.
  ADD COLUMN status_reason TEXT CHECK (status_reason IS NULL OR char_length(btrim(status_reason)) BETWEEN 1 AND 280),
  ADD COLUMN status_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Timestamps of the most recent suspension and archival. They are history, so they are not cleared.
  ADD COLUMN suspended_at TIMESTAMPTZ,
  ADD COLUMN archived_at TIMESTAMPTZ;

CREATE INDEX colleges_status_idx ON colleges (status);

-- campus_tenant.colleges was defined with SELECT * in migration 014, so Postgres froze its column list before
-- these columns existed. Recreate it, with the same definition, so tenant-scoped reads see the college status.
-- Appending columns is the only change CREATE OR REPLACE VIEW allows here, and it is additive.
CREATE OR REPLACE VIEW campus_tenant.colleges WITH (security_barrier = true) AS
  SELECT * FROM public.colleges WHERE id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;
