CREATE SCHEMA campus_tenant;
REVOKE ALL ON SCHEMA campus_tenant FROM PUBLIC;

CREATE FUNCTION campus_tenant.college_id() RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$ SELECT NULLIF(current_setting('campusbus.college_id', true), '')::bigint $$;

CREATE FUNCTION campus_tenant.write_college_id() RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog
AS $$
  SELECT COALESCE(campus_tenant.college_id(),
    (SELECT id FROM public.colleges WHERE slug = 'existing-campus'))
$$;

ALTER TABLE audit_events ADD COLUMN college_id BIGINT REFERENCES colleges(id);
UPDATE audit_events SET college_id = (SELECT id FROM colleges WHERE slug = 'existing-campus');
ALTER TABLE audit_events ALTER COLUMN college_id SET NOT NULL;

ALTER TABLE users ALTER COLUMN college_id SET DEFAULT campus_tenant.write_college_id();
CREATE VIEW campus_tenant.users WITH (security_barrier = true) AS
  SELECT * FROM public.users WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;

ALTER TABLE buses ALTER COLUMN college_id SET DEFAULT campus_tenant.write_college_id();
CREATE VIEW campus_tenant.buses WITH (security_barrier = true) AS
  SELECT * FROM public.buses WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;

ALTER TABLE routes ALTER COLUMN college_id SET DEFAULT campus_tenant.write_college_id();
CREATE VIEW campus_tenant.routes WITH (security_barrier = true) AS
  SELECT * FROM public.routes WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;

ALTER TABLE assignments ALTER COLUMN college_id SET DEFAULT campus_tenant.write_college_id();
CREATE VIEW campus_tenant.assignments WITH (security_barrier = true) AS
  SELECT * FROM public.assignments WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;

ALTER TABLE trips ALTER COLUMN college_id SET DEFAULT campus_tenant.write_college_id();
CREATE VIEW campus_tenant.trips WITH (security_barrier = true) AS
  SELECT * FROM public.trips WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;

ALTER TABLE incidents ALTER COLUMN college_id SET DEFAULT campus_tenant.write_college_id();
CREATE VIEW campus_tenant.incidents WITH (security_barrier = true) AS
  SELECT * FROM public.incidents WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;

ALTER TABLE announcements ALTER COLUMN college_id SET DEFAULT campus_tenant.write_college_id();
CREATE VIEW campus_tenant.announcements WITH (security_barrier = true) AS
  SELECT * FROM public.announcements WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;

ALTER TABLE bus_live ALTER COLUMN college_id SET DEFAULT campus_tenant.write_college_id();
CREATE VIEW campus_tenant.bus_live WITH (security_barrier = true) AS
  SELECT * FROM public.bus_live WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;

ALTER TABLE audit_events ALTER COLUMN college_id SET DEFAULT campus_tenant.write_college_id();
CREATE VIEW campus_tenant.audit_events WITH (security_barrier = true) AS
  SELECT * FROM public.audit_events WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;

CREATE VIEW campus_tenant.stops WITH (security_barrier = true) AS
  SELECT * FROM public.stops
  WHERE EXISTS (SELECT 1 FROM campus_tenant.routes parent WHERE parent.id = stops.route_id)
  WITH LOCAL CHECK OPTION;

CREATE VIEW campus_tenant.schedules WITH (security_barrier = true) AS
  SELECT * FROM public.schedules
  WHERE EXISTS (SELECT 1 FROM campus_tenant.routes parent WHERE parent.id = schedules.route_id)
  WITH LOCAL CHECK OPTION;

CREATE VIEW campus_tenant.telemetry_samples WITH (security_barrier = true) AS
  SELECT * FROM public.telemetry_samples
  WHERE EXISTS (SELECT 1 FROM campus_tenant.trips parent WHERE parent.id = telemetry_samples.trip_id)
  WITH LOCAL CHECK OPTION;

CREATE VIEW campus_tenant.sessions WITH (security_barrier = true) AS
  SELECT * FROM public.sessions
  WHERE EXISTS (SELECT 1 FROM campus_tenant.users parent WHERE parent.id = sessions.user_id)
  WITH LOCAL CHECK OPTION;

CREATE TABLE student_invitations (
  token_hash TEXT PRIMARY KEY,
  college_id BIGINT NOT NULL DEFAULT campus_tenant.write_college_id() REFERENCES colleges(id),
  email TEXT NOT NULL CHECK (email = lower(email) AND char_length(email) BETWEEN 3 AND 254),
  created_by BIGINT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '48 hours',
  FOREIGN KEY (college_id, created_by) REFERENCES users(college_id, id)
);
CREATE INDEX student_invitations_expiry_idx ON student_invitations(expires_at);
CREATE VIEW campus_tenant.student_invitations WITH (security_barrier = true) AS
  SELECT * FROM public.student_invitations WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;
