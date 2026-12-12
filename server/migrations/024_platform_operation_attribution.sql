-- Platform operators can work across colleges without impersonating a college member.
ALTER TABLE announcements ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE announcements ADD COLUMN platform_created_by BIGINT REFERENCES users(id);
ALTER TABLE announcements ADD CONSTRAINT announcements_one_author
  CHECK (num_nonnulls(created_by, platform_created_by) = 1);

ALTER TABLE incidents ADD COLUMN platform_resolved_by BIGINT REFERENCES users(id);
ALTER TABLE incidents ADD CONSTRAINT incidents_one_resolver
  CHECK (num_nonnulls(resolved_by, platform_resolved_by) <= 1);

CREATE FUNCTION prevent_audit_event_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Audit events are append-only';
END;
$$;
CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_audit_event_changes();
