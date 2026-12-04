-- Administrator-managed password recovery.
-- An administrator issues a temporary password. The user must change it before any
-- other API call succeeds. Only the password hash is stored; the temporary password
-- is shown once to the administrator and never written to the database or logs.
ALTER TABLE users
  ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN password_changed_at TIMESTAMPTZ;
