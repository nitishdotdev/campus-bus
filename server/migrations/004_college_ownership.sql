-- Preserve the existing installation as one institution during cutover.
-- The migration runner wraps this entire file in a transaction.
CREATE TABLE colleges (
  id BIGSERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO colleges (slug, name) VALUES ('existing-campus', 'Existing campus');

ALTER TABLE users ADD COLUMN college_id BIGINT REFERENCES colleges(id);
UPDATE users SET college_id = (SELECT id FROM colleges WHERE slug = 'existing-campus');
ALTER TABLE users ALTER COLUMN college_id SET NOT NULL;
ALTER TABLE users ADD UNIQUE (college_id, id);

ALTER TABLE buses ADD COLUMN college_id BIGINT REFERENCES colleges(id);
UPDATE buses SET college_id = (SELECT id FROM colleges WHERE slug = 'existing-campus');
ALTER TABLE buses ALTER COLUMN college_id SET NOT NULL;
ALTER TABLE buses ADD UNIQUE (college_id, id);

ALTER TABLE routes ADD COLUMN college_id BIGINT REFERENCES colleges(id);
UPDATE routes SET college_id = (SELECT id FROM colleges WHERE slug = 'existing-campus');
ALTER TABLE routes ALTER COLUMN college_id SET NOT NULL;
ALTER TABLE routes ADD UNIQUE (college_id, id);

ALTER TABLE assignments ADD COLUMN college_id BIGINT REFERENCES colleges(id);
UPDATE assignments SET college_id = (SELECT id FROM colleges WHERE slug = 'existing-campus');
ALTER TABLE assignments ALTER COLUMN college_id SET NOT NULL;
ALTER TABLE assignments ADD UNIQUE (college_id, id);

ALTER TABLE trips ADD COLUMN college_id BIGINT REFERENCES colleges(id);
UPDATE trips SET college_id = (SELECT id FROM colleges WHERE slug = 'existing-campus');
ALTER TABLE trips ALTER COLUMN college_id SET NOT NULL;
ALTER TABLE trips ADD UNIQUE (college_id, id);

ALTER TABLE incidents ADD COLUMN college_id BIGINT REFERENCES colleges(id);
UPDATE incidents SET college_id = (SELECT id FROM colleges WHERE slug = 'existing-campus');
ALTER TABLE incidents ALTER COLUMN college_id SET NOT NULL;
ALTER TABLE incidents ADD UNIQUE (college_id, id);

ALTER TABLE announcements ADD COLUMN college_id BIGINT REFERENCES colleges(id);
UPDATE announcements SET college_id = (SELECT id FROM colleges WHERE slug = 'existing-campus');
ALTER TABLE announcements ALTER COLUMN college_id SET NOT NULL;
ALTER TABLE announcements ADD UNIQUE (college_id, id);

ALTER TABLE bus_live ADD COLUMN college_id BIGINT REFERENCES colleges(id);
UPDATE bus_live SET college_id = (SELECT id FROM colleges WHERE slug = 'existing-campus');
ALTER TABLE bus_live ALTER COLUMN college_id SET NOT NULL;

ALTER TABLE assignments ADD FOREIGN KEY (college_id, driver_id) REFERENCES users(college_id, id);
ALTER TABLE assignments ADD FOREIGN KEY (college_id, route_id) REFERENCES routes(college_id, id);
ALTER TABLE assignments ADD FOREIGN KEY (college_id, bus_id) REFERENCES buses(college_id, id);
ALTER TABLE trips ADD FOREIGN KEY (college_id, assignment_id) REFERENCES assignments(college_id, id);
ALTER TABLE trips ADD FOREIGN KEY (college_id, driver_id) REFERENCES users(college_id, id);
ALTER TABLE trips ADD FOREIGN KEY (college_id, route_id) REFERENCES routes(college_id, id);
ALTER TABLE trips ADD FOREIGN KEY (college_id, bus_id) REFERENCES buses(college_id, id);
ALTER TABLE incidents ADD FOREIGN KEY (college_id, reported_by) REFERENCES users(college_id, id);
ALTER TABLE incidents ADD FOREIGN KEY (college_id, resolved_by) REFERENCES users(college_id, id);
ALTER TABLE incidents ADD FOREIGN KEY (college_id, trip_id) REFERENCES trips(college_id, id);
ALTER TABLE incidents ADD FOREIGN KEY (college_id, bus_id) REFERENCES buses(college_id, id);
ALTER TABLE announcements ADD FOREIGN KEY (college_id, created_by) REFERENCES users(college_id, id);
ALTER TABLE bus_live ADD FOREIGN KEY (college_id, trip_id) REFERENCES trips(college_id, id);
ALTER TABLE bus_live ADD FOREIGN KEY (college_id, route_id) REFERENCES routes(college_id, id);
ALTER TABLE bus_live ADD FOREIGN KEY (college_id, bus_id) REFERENCES buses(college_id, id);
ALTER TABLE buses DROP CONSTRAINT buses_code_key, ADD UNIQUE (college_id, code);
ALTER TABLE routes DROP CONSTRAINT routes_code_key, ADD UNIQUE (college_id, code);
