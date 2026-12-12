-- Trips record why they ended, so an administrative termination never reads as a completed journey.
-- Additive: legacy rows stay NULL, meaning the reason was not recorded.
ALTER TABLE trips ADD COLUMN end_reason TEXT CHECK (end_reason IS NULL OR end_reason IN ('completed', 'administrative'));

-- campus_tenant.trips was defined with SELECT * in migration 006, so its column list is frozen. Recreate it with the same definition.
CREATE OR REPLACE VIEW campus_tenant.trips WITH (security_barrier = true) AS
  SELECT * FROM public.trips WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;
