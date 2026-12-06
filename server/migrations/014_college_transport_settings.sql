ALTER TABLE colleges ADD COLUMN transport_email TEXT CHECK (transport_email IS NULL OR length(transport_email) <= 254);
ALTER TABLE colleges ADD COLUMN chat_retention_days INT NOT NULL DEFAULT 7 CHECK (chat_retention_days BETWEEN 1 AND 90);
CREATE VIEW campus_tenant.colleges WITH (security_barrier = true) AS
  SELECT * FROM public.colleges WHERE id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;
