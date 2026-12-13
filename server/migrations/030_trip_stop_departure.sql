-- Keep departure evidence through refresh and API restart, even on loops where
-- two successive visits have identical coordinates. No additional GPS history.
ALTER TABLE public.trips ADD COLUMN departed_stop_index integer
  CHECK (departed_stop_index IS NULL OR (departed_stop_index >= 0 AND departed_stop_index < next_stop_index));
CREATE OR REPLACE VIEW campus_tenant.trips WITH (security_barrier = true) AS
  SELECT * FROM public.trips WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;
