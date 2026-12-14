-- First-party engagement stores a user and IST date only; no identifiers leave PostgreSQL.
-- Keep a single daily observation per student/driver, and delete on account removal.
CREATE TABLE meaningful_activity_days (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active_on DATE NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('student', 'driver')),
  PRIMARY KEY (user_id, active_on, role)
);

CREATE INDEX meaningful_activity_days_retention_idx ON meaningful_activity_days (active_on);
