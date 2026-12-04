-- CampusBus initial schema.
-- Conventions: BIGSERIAL keys, timestamptz stored in UTC, CHECK constraints for
-- enums and ranges, partial unique indexes for "at most one active ..." invariants.

CREATE TABLE users (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email) AND char_length(email) BETWEEN 3 AND 254),
  full_name TEXT NOT NULL CHECK (char_length(btrim(full_name)) BETWEEN 1 AND 120),
  role TEXT NOT NULL CHECK (role IN ('student', 'driver', 'admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Session tokens and CSRF tokens are stored only as SHA-256 hashes.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  csrf_token TEXT NOT NULL,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

CREATE TABLE buses (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (char_length(btrim(code)) BETWEEN 1 AND 30),
  capacity INT NOT NULL CHECK (capacity BETWEEN 1 AND 200),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE routes (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (char_length(btrim(code)) BETWEEN 1 AND 30),
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ordered stops. Positions are contiguous from 0 and are replaced as a set by the service layer.
CREATE TABLE stops (
  id BIGSERIAL PRIMARY KEY,
  route_id BIGINT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  position INT NOT NULL CHECK (position >= 0),
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  lat DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  UNIQUE (route_id, position)
);

-- Departure times are wall-clock times in Asia/Kolkata. days uses ISO weekdays (1 = Monday).
CREATE TABLE schedules (
  id BIGSERIAL PRIMARY KEY,
  route_id BIGINT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  departure_time TIME NOT NULL,
  days SMALLINT[] NOT NULL CHECK (cardinality(days) BETWEEN 1 AND 7 AND days <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]),
  UNIQUE (route_id, departure_time)
);

CREATE TABLE assignments (
  id BIGSERIAL PRIMARY KEY,
  driver_id BIGINT NOT NULL REFERENCES users(id),
  bus_id BIGINT NOT NULL REFERENCES buses(id),
  route_id BIGINT NOT NULL REFERENCES routes(id),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  CHECK (active = (ended_at IS NULL))
);
-- A driver and a bus can each hold at most one active assignment.
CREATE UNIQUE INDEX assignments_one_active_driver ON assignments (driver_id) WHERE active;
CREATE UNIQUE INDEX assignments_one_active_bus ON assignments (bus_id) WHERE active;

CREATE TABLE trips (
  id BIGSERIAL PRIMARY KEY,
  assignment_id BIGINT NOT NULL REFERENCES assignments(id),
  driver_id BIGINT NOT NULL REFERENCES users(id),
  bus_id BIGINT NOT NULL REFERENCES buses(id),
  route_id BIGINT NOT NULL REFERENCES routes(id),
  source TEXT NOT NULL CHECK (source IN ('production', 'simulated')),
  status TEXT NOT NULL CHECK (status IN ('active', 'ended')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  next_stop_index INT NOT NULL DEFAULT 0 CHECK (next_stop_index >= 0),
  candidate_index INT,
  candidate_since TIMESTAMPTZ,
  last_seq BIGINT,
  last_recorded_at TIMESTAMPTZ,
  last_lat DOUBLE PRECISION,
  last_lng DOUBLE PRECISION,
  last_accuracy_m DOUBLE PRECISION,
  CHECK ((status = 'active') = (ended_at IS NULL))
);
-- Concurrency guarantees: at most one active trip per bus and per driver.
CREATE UNIQUE INDEX trips_one_active_per_bus ON trips (bus_id) WHERE status = 'active';
CREATE UNIQUE INDEX trips_one_active_per_driver ON trips (driver_id) WHERE status = 'active';
CREATE INDEX trips_route_started_idx ON trips (route_id, started_at DESC);

-- Raw accepted samples. Purged after TELEMETRY_RETENTION_DAYS. Students never produce rows here.
CREATE TABLE telemetry_samples (
  id BIGSERIAL PRIMARY KEY,
  trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  seq BIGINT NOT NULL CHECK (seq >= 1),
  lat DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  accuracy_m DOUBLE PRECISION NOT NULL CHECK (accuracy_m >= 0),
  heading_deg DOUBLE PRECISION CHECK (heading_deg IS NULL OR heading_deg BETWEEN 0 AND 360),
  speed_mps DOUBLE PRECISION CHECK (speed_mps IS NULL OR speed_mps BETWEEN 0 AND 60),
  recorded_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source TEXT NOT NULL CHECK (source IN ('production', 'simulated')),
  UNIQUE (trip_id, seq)
);
CREATE INDEX telemetry_samples_received_idx ON telemetry_samples (received_at);

-- One row per bus: the latest state broadcast to viewers. version increases on every change.
CREATE TABLE bus_live (
  bus_id BIGINT PRIMARY KEY REFERENCES buses(id),
  route_id BIGINT REFERENCES routes(id),
  trip_id BIGINT REFERENCES trips(id),
  trip_active BOOLEAN NOT NULL DEFAULT false,
  source TEXT CHECK (source IS NULL OR source IN ('production', 'simulated')),
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  accuracy_m DOUBLE PRECISION,
  heading_deg DOUBLE PRECISION,
  speed_mps DOUBLE PRECISION,
  recorded_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ,
  next_stop_index INT NOT NULL DEFAULT 0,
  version BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((lat IS NULL) = (lng IS NULL) AND (lat IS NULL) = (received_at IS NULL))
);

CREATE TABLE incidents (
  id BIGSERIAL PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('BREAKDOWN', 'MEDICAL', 'ACCIDENT', 'DELAY', 'OTHER')),
  bus_id BIGINT NOT NULL REFERENCES buses(id),
  trip_id BIGINT REFERENCES trips(id),
  reported_by BIGINT NOT NULL REFERENCES users(id),
  note TEXT CHECK (note IS NULL OR char_length(note) <= 500),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  resolved_by BIGINT REFERENCES users(id),
  CHECK ((status = 'resolved') = (resolved_at IS NOT NULL))
);
CREATE INDEX incidents_status_created_idx ON incidents (status, created_at DESC);

CREATE TABLE announcements (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  body TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'alert')),
  published BOOLEAN NOT NULL DEFAULT true,
  expires_at TIMESTAMPTZ,
  created_by BIGINT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX announcements_created_idx ON announcements (created_at DESC);

-- Administrative actions. Never store passwords, tokens or raw telemetry here.
CREATE TABLE audit_events (
  id BIGSERIAL PRIMARY KEY,
  actor_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_created_idx ON audit_events (created_at DESC);
