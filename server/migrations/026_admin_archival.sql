-- Reversible soft deletion for buses and announcements (Phase 3).
-- Archived rows keep their trips, telemetry, incidents and audit history. Operational lists exclude them.
ALTER TABLE buses
  ADD COLUMN archived_at TIMESTAMPTZ,
  ADD COLUMN archived_by BIGINT REFERENCES users(id),
  ADD CONSTRAINT buses_archive_pair CHECK ((archived_at IS NULL) = (archived_by IS NULL));

ALTER TABLE announcements
  ADD COLUMN archived_at TIMESTAMPTZ,
  ADD COLUMN archived_by BIGINT REFERENCES users(id),
  ADD CONSTRAINT announcements_archive_pair CHECK ((archived_at IS NULL) = (archived_by IS NULL));

-- The tenant views are SELECT * snapshots (migration 005). Recreate them so the new columns are visible
-- inside the college boundary. New columns are appended, so CREATE OR REPLACE is valid (as in migration 006).
CREATE OR REPLACE VIEW campus_tenant.buses WITH (security_barrier = true) AS
  SELECT * FROM public.buses WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;

CREATE OR REPLACE VIEW campus_tenant.announcements WITH (security_barrier = true) AS
  SELECT * FROM public.announcements WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;
