SET LOCAL lock_timeout = '3s';

-- Defaults evaluated through an updatable tenant view must never require
-- direct SELECT on public.colleges. Preserve the legacy operator seed default.
ALTER FUNCTION campus_tenant.write_college_id() SECURITY DEFINER;
REVOKE ALL ON FUNCTION campus_tenant.write_college_id() FROM PUBLIC;

-- The college status editor only needs to know whether a member is protected.
CREATE VIEW campus_tenant.protected_accounts WITH (security_barrier = true) AS
  SELECT p.user_id
    FROM public.platform_admins p
    JOIN public.users u ON u.id = p.user_id
   WHERE u.college_id = campus_tenant.college_id() AND p.revoked_at IS NULL;
REVOKE ALL ON campus_tenant.protected_accounts FROM PUBLIC;
