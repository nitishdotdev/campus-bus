CREATE TABLE chat_members (
  college_id BIGINT NOT NULL DEFAULT campus_tenant.write_college_id(),
  user_id BIGINT NOT NULL,
  trip_id BIGINT NOT NULL,
  last_read_id BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (trip_id, user_id),
  FOREIGN KEY (college_id, user_id) REFERENCES users(college_id, id),
  FOREIGN KEY (college_id, trip_id) REFERENCES trips(college_id, id)
);
CREATE TABLE chat_messages (
  id BIGSERIAL PRIMARY KEY,
  college_id BIGINT NOT NULL DEFAULT campus_tenant.write_college_id(),
  trip_id BIGINT NOT NULL,
  sender_id BIGINT NOT NULL,
  body TEXT NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  hidden_at TIMESTAMPTZ,
  UNIQUE (college_id, id),
  FOREIGN KEY (college_id, trip_id) REFERENCES trips(college_id, id),
  FOREIGN KEY (college_id, sender_id) REFERENCES users(college_id, id),
  FOREIGN KEY (trip_id, sender_id) REFERENCES chat_members(trip_id, user_id)
);
CREATE INDEX chat_messages_trip_id_idx ON chat_messages(trip_id, id DESC);
CREATE INDEX chat_messages_created_at_idx ON chat_messages(created_at);
CREATE TABLE chat_reports (
  college_id BIGINT NOT NULL DEFAULT campus_tenant.write_college_id(),
  message_id BIGINT NOT NULL,
  reporter_id BIGINT NOT NULL,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  PRIMARY KEY (message_id, reporter_id),
  FOREIGN KEY (college_id, message_id) REFERENCES chat_messages(college_id, id) ON DELETE CASCADE,
  FOREIGN KEY (college_id, reporter_id) REFERENCES users(college_id, id)
);
CREATE VIEW campus_tenant.chat_members WITH (security_barrier = true) AS
  SELECT * FROM public.chat_members WHERE college_id = campus_tenant.college_id() WITH LOCAL CHECK OPTION;
CREATE VIEW campus_tenant.chat_messages WITH (security_barrier = true) AS
  SELECT * FROM public.chat_messages WHERE college_id = campus_tenant.college_id() WITH LOCAL CHECK OPTION;
CREATE VIEW campus_tenant.chat_reports WITH (security_barrier = true) AS
  SELECT * FROM public.chat_reports WHERE college_id = campus_tenant.college_id() WITH LOCAL CHECK OPTION;
