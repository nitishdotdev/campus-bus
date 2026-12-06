CREATE TABLE saved_routes (
  college_id BIGINT NOT NULL DEFAULT campus_tenant.write_college_id(),
  user_id BIGINT NOT NULL,
  route_id BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, route_id),
  FOREIGN KEY (college_id, user_id) REFERENCES users(college_id, id) ON DELETE CASCADE,
  FOREIGN KEY (college_id, route_id) REFERENCES routes(college_id, id) ON DELETE CASCADE
);
CREATE INDEX saved_routes_route_idx ON saved_routes (college_id, route_id);
CREATE VIEW campus_tenant.saved_routes WITH (security_barrier = true) AS
  SELECT * FROM public.saved_routes WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;
