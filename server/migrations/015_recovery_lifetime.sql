-- Additive: only accounts already awaiting recovery must ask for a fresh code.
-- A legacy temporary password has no trustworthy issue time; do not extend it.
ALTER TABLE public.users
  ADD COLUMN temporary_password_expires_at TIMESTAMPTZ,
  ADD COLUMN temporary_password_claimed_at TIMESTAMPTZ;
UPDATE public.users SET temporary_password_expires_at = CURRENT_TIMESTAMP WHERE must_change_password;
CREATE OR REPLACE VIEW campus_tenant.users WITH (security_barrier = true) AS
  SELECT * FROM public.users WHERE college_id = campus_tenant.college_id()
  WITH LOCAL CHECK OPTION;
