CREATE TABLE announcement_reads (
  college_id BIGINT NOT NULL DEFAULT campus_tenant.write_college_id(),
  user_id BIGINT NOT NULL,
  announcement_id BIGINT NOT NULL,
  read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, announcement_id),
  FOREIGN KEY (college_id, user_id) REFERENCES users(college_id, id) ON DELETE CASCADE,
  FOREIGN KEY (college_id, announcement_id) REFERENCES announcements(college_id, id) ON DELETE CASCADE
);
CREATE INDEX announcement_reads_announcement_idx ON announcement_reads (college_id, announcement_id);
CREATE VIEW campus_tenant.announcement_reads WITH (security_barrier = true) AS
  SELECT * FROM public.announcement_reads WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;
