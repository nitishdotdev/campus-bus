-- Additive change: old observations remain recognizable, with no invented feature.
ALTER TABLE public.meaningful_activity_days DROP CONSTRAINT meaningful_activity_days_role_check;
ALTER TABLE public.meaningful_activity_days ADD CONSTRAINT meaningful_activity_days_role_check
  CHECK (role IN ('student', 'driver', 'admin'));
CREATE TABLE public.analytics_feature_days (
  user_id BIGINT NOT NULL,
  grant_id BIGINT NOT NULL,
  active_on DATE NOT NULL,
  feature TEXT NOT NULL CHECK (feature IN ('route_saved', 'live_route_requested', 'production_trip_started', 'assignment_created')),
  PRIMARY KEY (user_id, grant_id, active_on, feature),
  FOREIGN KEY (user_id, grant_id) REFERENCES public.analytics_consents(user_id, grant_id) ON DELETE CASCADE
);
CREATE INDEX analytics_feature_days_retention_idx ON public.analytics_feature_days (active_on);
