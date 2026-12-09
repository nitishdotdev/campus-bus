-- Persistent driver assignment notifications. Additive only: earlier backends never read or write this table,
-- so rolling back to them leaves it in place and harmless.
--
-- One row per (driver, assignment, kind). The unique key makes a repeated request or a re-delivered event
-- insert nothing new. read_at is NULL while unread.
CREATE TABLE driver_notifications (
  id BIGSERIAL PRIMARY KEY,
  college_id BIGINT NOT NULL DEFAULT campus_tenant.write_college_id() REFERENCES colleges(id),
  driver_id BIGINT NOT NULL,
  assignment_id BIGINT NOT NULL REFERENCES assignments(id),
  kind TEXT NOT NULL CHECK (kind IN ('assigned', 'revoked')),
  bus_code TEXT NOT NULL,
  route_name TEXT NOT NULL,
  first_stop TEXT,
  last_stop TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at TIMESTAMPTZ,
  FOREIGN KEY (college_id, driver_id) REFERENCES users(college_id, id) ON DELETE CASCADE,
  UNIQUE (driver_id, assignment_id, kind)
);
CREATE INDEX driver_notifications_inbox ON driver_notifications (college_id, driver_id, created_at DESC);
CREATE VIEW campus_tenant.driver_notifications WITH (security_barrier = true) AS
  SELECT * FROM public.driver_notifications WHERE college_id = campus_tenant.college_id() WITH LOCAL CHECK OPTION;
