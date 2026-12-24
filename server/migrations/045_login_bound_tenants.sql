-- Bind runtime campus context to the actual authenticated PostgreSQL login.
-- No live rows, credentials, or existing migration files are changed.
SET LOCAL lock_timeout = '3s';

CREATE SCHEMA campus_authz;
REVOKE ALL ON SCHEMA campus_authz FROM PUBLIC;
CREATE TABLE campus_authz.runtime_identities (
  login_name name PRIMARY KEY,
  role_kind text NOT NULL CHECK (role_kind IN ('tenant','platform')),
  college_id bigint REFERENCES public.colleges(id) ON DELETE RESTRICT,
  CHECK ((role_kind = 'tenant' AND college_id IS NOT NULL) OR
         (role_kind = 'platform' AND college_id IS NULL))
);
REVOKE ALL ON TABLE campus_authz.runtime_identities FROM PUBLIC;

-- Migration owner only. Re-running for the same binding is safe; rebinding a
-- live credential or granting a role with administrative capabilities is not.
CREATE FUNCTION campus_authz.bind_runtime(target_login name, target_kind text, target_college bigint) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE r record;
BEGIN
  SELECT oid, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole,
    rolreplication, rolbypassrls INTO r
    FROM pg_roles WHERE rolname = target_login;
  IF NOT FOUND OR NOT r.rolcanlogin OR r.rolsuper OR r.rolcreatedb
    OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
    OR EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
  THEN
    RAISE EXCEPTION 'Unsafe runtime login' USING ERRCODE = '42501';
  END IF;
  INSERT INTO campus_authz.runtime_identities(login_name, role_kind, college_id)
    VALUES (target_login, target_kind, target_college)
    ON CONFLICT (login_name) DO NOTHING;
  IF NOT EXISTS (
    SELECT FROM campus_authz.runtime_identities AS ri
      WHERE ri.login_name = target_login AND ri.role_kind = target_kind
        AND ri.college_id IS NOT DISTINCT FROM target_college
  ) THEN
    RAISE EXCEPTION 'Runtime login binding mismatch' USING ERRCODE = '42501';
  END IF;
END $$;
REVOKE ALL ON FUNCTION campus_authz.bind_runtime(name,text,bigint) FROM PUBLIC;

CREATE OR REPLACE FUNCTION campus_tenant.college_id() RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  bound_kind text;
  bound_college bigint;
  requested text := NULLIF(current_setting('campusbus.college_id', true), '');
BEGIN
  -- This is the actual function owner, not a SET ROLE performed by a runtime login.
  -- Migration/seed and owner-only local tests retain their legacy scoped access.
  IF session_user = current_user THEN
    RETURN requested::bigint;
  END IF;
  SELECT ri.role_kind, ri.college_id INTO bound_kind, bound_college
    FROM campus_authz.runtime_identities AS ri WHERE ri.login_name = session_user;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unmapped database runtime identity' USING ERRCODE = '42501';
  END IF;
  IF bound_kind = 'tenant' THEN
    IF requested IS NOT NULL AND requested <> bound_college::text THEN
      RAISE EXCEPTION 'College context does not match database login' USING ERRCODE = '42501';
    END IF;
    RETURN bound_college;
  END IF;
  -- Only the separately authorized platform runtime can select a college scope.
  RETURN requested::bigint;
END $$;
REVOKE ALL ON FUNCTION campus_tenant.college_id() FROM PUBLIC;

CREATE OR REPLACE FUNCTION campus_tenant.write_college_id() RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE selected bigint := campus_tenant.college_id();
BEGIN
  IF selected IS NOT NULL THEN RETURN selected; END IF;
  IF session_user = current_user THEN
    RETURN (SELECT id FROM public.colleges WHERE slug = 'existing-campus');
  END IF;
  RAISE EXCEPTION 'College write requires a bound scope' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION campus_tenant.write_college_id() FROM PUBLIC;
