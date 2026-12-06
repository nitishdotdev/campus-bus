ALTER TABLE trips ADD COLUMN passenger_count INT CHECK (passenger_count BETWEEN 0 AND 200);
ALTER TABLE trips ADD COLUMN occupancy_reported_at TIMESTAMPTZ;
CREATE OR REPLACE VIEW campus_tenant.trips WITH (security_barrier = true) AS
  SELECT * FROM public.trips WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;
