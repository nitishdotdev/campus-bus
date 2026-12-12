-- Optional driver receipt, not a workflow gate. Old backends ignore the nullable column.
-- No backfill: having received/read a notification is not consent to an assignment.
ALTER TABLE public.assignments ADD COLUMN driver_acknowledged_at TIMESTAMPTZ;
CREATE OR REPLACE VIEW campus_tenant.assignments WITH (security_barrier = true) AS
  SELECT * FROM public.assignments WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;
