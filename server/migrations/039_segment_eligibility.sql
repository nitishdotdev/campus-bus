-- Ending service is an operational action, not proof of a complete run.
-- Keep existing journeys ineligible. Future journeys are classified under
-- the trip lock while the original stop list is still in effect.
ALTER TABLE public.trips ADD COLUMN all_stops_confirmed boolean NOT NULL DEFAULT false;
ALTER TABLE public.trips ADD CONSTRAINT confirmed_production_trip CHECK (
  NOT all_stops_confirmed OR (
    source = 'production' AND status = 'ended' AND end_reason IS NOT DISTINCT FROM 'completed'
    AND next_stop_index > 0
  )
) NOT VALID;
CREATE OR REPLACE VIEW campus_tenant.trips WITH (security_barrier = true) AS
  SELECT * FROM public.trips WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;

-- Incident exclusion is by trip even if a report is resolved later.
CREATE INDEX incidents_by_trip ON public.incidents (trip_id) WHERE trip_id IS NOT NULL;
