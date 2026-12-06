CREATE TABLE notification_preferences (
  user_id BIGINT PRIMARY KEY,
  college_id BIGINT NOT NULL DEFAULT campus_tenant.write_college_id(),
  trip_updates BOOLEAN NOT NULL DEFAULT true,
  service_updates BOOLEAN NOT NULL DEFAULT true,
  announcement_updates BOOLEAN NOT NULL DEFAULT true,
  chat_updates BOOLEAN NOT NULL DEFAULT true,
  FOREIGN KEY (college_id, user_id) REFERENCES users(college_id, id) ON DELETE CASCADE
);
CREATE VIEW campus_tenant.notification_preferences WITH (security_barrier = true) AS
  SELECT * FROM public.notification_preferences WHERE college_id = campus_tenant.college_id() WITH LOCAL CHECK OPTION;
