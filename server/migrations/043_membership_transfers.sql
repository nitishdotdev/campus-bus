-- A user's first membership id is their permanent global identity. Later
-- memberships point directly at that root, even when returning to a campus.
-- No speculative matching of pre-existing accounts or table rewrite.
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.users
  ADD COLUMN identity_root_id bigint REFERENCES public.users(id) ON DELETE RESTRICT,
  ADD COLUMN membership_ended_at timestamptz,
  ADD COLUMN historical_email text,
  ALTER COLUMN email DROP NOT NULL,
  ADD CONSTRAINT membership_login CHECK (
    (membership_ended_at IS NULL AND email IS NOT NULL AND historical_email IS NULL)
    OR (membership_ended_at IS NOT NULL AND email IS NULL AND historical_email IS NOT NULL
        AND status = 'disabled' AND password_hash = 'retired' AND recovery_email_verified_address IS NULL)
  );
-- A suspended current membership also blocks a second account for that identity.
CREATE UNIQUE INDEX users_current_identity ON public.users ((coalesce(identity_root_id, id)))
  WHERE membership_ended_at IS NULL;
-- The tenant view deliberately retains its existing column list. It cannot
-- link accounts, access another campus or reverse an ended membership.
