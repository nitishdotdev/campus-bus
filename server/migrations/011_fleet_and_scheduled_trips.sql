ALTER TABLE buses ADD COLUMN registration_number TEXT CHECK (
  registration_number IS NULL OR length(btrim(registration_number)) BETWEEN 1 AND 32
);
CREATE UNIQUE INDEX buses_registration_by_college ON buses (college_id, upper(registration_number))
  WHERE registration_number IS NOT NULL;
CREATE OR REPLACE VIEW campus_tenant.buses WITH (security_barrier = true) AS
  SELECT * FROM public.buses WHERE college_id = campus_tenant.college_id() WITH LOCAL CHECK OPTION;

ALTER TABLE schedules ADD UNIQUE (route_id, id);
ALTER TABLE trips ADD COLUMN schedule_id BIGINT;
ALTER TABLE trips ADD COLUMN service_date DATE;
ALTER TABLE trips ADD COLUMN planned_departure TIME;
ALTER TABLE trips ADD FOREIGN KEY (route_id, schedule_id)
  REFERENCES schedules(route_id, id) ON DELETE SET NULL (schedule_id);
CREATE INDEX trips_schedule_service_idx ON trips (route_id, schedule_id, service_date);
CREATE OR REPLACE VIEW campus_tenant.trips WITH (security_barrier = true) AS
  SELECT * FROM public.trips WHERE college_id = campus_tenant.college_id() WITH LOCAL CHECK OPTION;

ALTER TABLE schedules ADD COLUMN arrival_time TIME;
ALTER TABLE schedules ADD COLUMN direction TEXT CHECK (direction IS NULL OR length(btrim(direction)) BETWEEN 1 AND 60);
CREATE OR REPLACE VIEW campus_tenant.schedules WITH (security_barrier = true) AS
  SELECT * FROM public.schedules
  WHERE EXISTS (SELECT 1 FROM campus_tenant.routes parent WHERE parent.id = schedules.route_id)
  WITH LOCAL CHECK OPTION;
