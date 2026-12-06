CREATE TABLE service_notices (
  id BIGSERIAL PRIMARY KEY,
  college_id BIGINT NOT NULL DEFAULT campus_tenant.write_college_id(),
  route_id BIGINT NOT NULL,
  schedule_id BIGINT NOT NULL,
  service_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('delayed', 'cancelled')),
  note TEXT NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 300),
  UNIQUE (schedule_id, service_date),
  FOREIGN KEY (college_id, route_id) REFERENCES routes(college_id, id) ON DELETE CASCADE,
  FOREIGN KEY (route_id, schedule_id) REFERENCES schedules(route_id, id) ON DELETE CASCADE
);
CREATE INDEX service_notices_college_date ON service_notices(college_id, service_date);
CREATE VIEW campus_tenant.service_notices WITH (security_barrier = true) AS
  SELECT * FROM public.service_notices WHERE college_id = campus_tenant.college_id() WITH LOCAL CHECK OPTION;
