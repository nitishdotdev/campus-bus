ALTER TABLE stops ADD UNIQUE (route_id, id);
CREATE TABLE boarding_preferences (
  user_id BIGINT PRIMARY KEY,
  college_id BIGINT NOT NULL DEFAULT campus_tenant.write_college_id(),
  route_id BIGINT NOT NULL,
  stop_id BIGINT,
  FOREIGN KEY (college_id, user_id) REFERENCES users(college_id, id) ON DELETE CASCADE,
  FOREIGN KEY (college_id, route_id) REFERENCES routes(college_id, id) ON DELETE CASCADE,
  FOREIGN KEY (route_id, stop_id) REFERENCES stops(route_id, id) ON DELETE SET NULL (stop_id)
);
CREATE INDEX boarding_preferences_route_idx ON boarding_preferences (college_id, route_id, stop_id);
CREATE VIEW campus_tenant.boarding_preferences WITH (security_barrier = true) AS
  SELECT * FROM public.boarding_preferences WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;
