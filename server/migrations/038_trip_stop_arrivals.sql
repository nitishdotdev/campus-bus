-- No backfill from snapshots. Only confirmed production progress is eligible.
-- Durations run from first confirmed fence entry to the next entry, including
-- time at the origin. No second copy of location samples or driver details.
CREATE TABLE public.trip_stop_arrivals (
  trip_id bigint NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  route_id bigint NOT NULL REFERENCES public.routes(id),
  position integer NOT NULL CHECK (position >= 0),
  stop_id bigint NOT NULL,
  arrived_at timestamptz NOT NULL,
  departed_at timestamptz CHECK (departed_at > arrived_at),
  outgoing_gap boolean NOT NULL DEFAULT false,
  previous_stop_id bigint,
  segment_seconds integer CHECK (segment_seconds > 0),
  previous_dwell_seconds integer CHECK (
    segment_seconds IS NOT NULL AND previous_dwell_seconds BETWEEN 0 AND segment_seconds
    OR previous_dwell_seconds IS NULL
  ),
  PRIMARY KEY (trip_id, position),
  CHECK (segment_seconds IS NULL OR previous_stop_id IS NOT NULL)
);
CREATE INDEX trip_stop_segment_history ON public.trip_stop_arrivals
  (route_id, stop_id, previous_stop_id, arrived_at DESC)
  INCLUDE (segment_seconds, previous_dwell_seconds)
  WHERE segment_seconds IS NOT NULL;
CREATE INDEX trip_stop_arrival_retention ON public.trip_stop_arrivals (arrived_at);

CREATE VIEW campus_tenant.trip_stop_arrivals WITH (security_barrier = true) AS
  SELECT * FROM public.trip_stop_arrivals
  WHERE EXISTS (
    SELECT 1 FROM campus_tenant.trips parent
    WHERE parent.id = trip_stop_arrivals.trip_id
      AND parent.route_id = trip_stop_arrivals.route_id AND parent.source = 'production'
  ) WITH LOCAL CHECK OPTION;

-- The route editor preserves stop identity for student preferences, even
-- when a marker moves. Retire durations for both incident legs in that case.
CREATE FUNCTION public.invalidate_moved_stop_segments() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  UPDATE public.trip_stop_arrivals
     SET segment_seconds = NULL, previous_dwell_seconds = NULL
   WHERE route_id = OLD.route_id AND segment_seconds IS NOT NULL
     AND (stop_id = OLD.id OR previous_stop_id = OLD.id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER invalidate_moved_stop_segments
  AFTER UPDATE OF lat, lng ON public.stops
  FOR EACH ROW WHEN (OLD.lat IS DISTINCT FROM NEW.lat OR OLD.lng IS DISTINCT FROM NEW.lng)
  EXECUTE FUNCTION public.invalidate_moved_stop_segments();
