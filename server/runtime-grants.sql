-- Apply after migrations, as the schema owner. Supply fresh, unprivileged
-- LOGINs as psql variables tenant_role, tenant_college_id and platform_role.
-- Run once for each college's distinct login, always with the same platform
-- login. A binding is immutable for a credential; the owner must provision
-- a fresh role for a different college.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL search_path = pg_catalog, public;

-- A portable --no-acl restore reinstates PostgreSQL's default PUBLIC
-- EXECUTE. Restore the boundary before either runtime can use the schema.
REVOKE ALL ON SCHEMA campus_tenant FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA campus_tenant FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.invalidate_moved_stop_segments() FROM PUBLIC;
REVOKE ALL ON SCHEMA campus_authz FROM PUBLIC;
REVOKE ALL ON TABLE campus_authz.runtime_identities FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION campus_authz.bind_runtime(name,text,bigint) FROM PUBLIC;
SELECT campus_authz.bind_runtime(:'tenant_role'::name, 'tenant', :'tenant_college_id'::bigint);
SELECT campus_authz.bind_runtime(:'platform_role'::name, 'platform', NULL);
-- Disallow writable temporary relations that could shadow unqualified names
-- on reused runtime sessions. The database owner retains implicit privilege.
DO $$ BEGIN
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
END $$;

GRANT USAGE ON SCHEMA campus_tenant TO :"tenant_role", :"platform_role";
GRANT EXECUTE ON FUNCTION campus_tenant.college_id(), campus_tenant.write_college_id(),
  campus_tenant.live_bus_projection_cached_v2(bigint,bigint,bigint,integer,uuid,timestamptz,timestamptz)
  TO :"tenant_role", :"platform_role";

-- College operations. The login has no privileges on public tables, no
-- password-hash or session-token reads, and cannot write platform audits.
GRANT SELECT (id,email,full_name,role,status,created_at,updated_at,college_id),
  INSERT (email,full_name,role,password_hash),
  UPDATE (status,password_hash,must_change_password,password_changed_at,updated_at)
  ON campus_tenant.users TO :"tenant_role";
GRANT SELECT (user_id,revoked_at), UPDATE (revoked_at)
  ON campus_tenant.sessions TO :"tenant_role";
GRANT SELECT, UPDATE (name,transport_email,chat_retention_days)
  ON campus_tenant.colleges TO :"tenant_role";
GRANT SELECT ON campus_tenant.protected_accounts TO :"tenant_role";
GRANT SELECT, INSERT ON campus_tenant.audit_events, campus_tenant.telemetry_samples,
  campus_tenant.announcement_reads TO :"tenant_role";
GRANT INSERT, SELECT (expires_at) ON campus_tenant.student_invitations TO :"tenant_role";
GRANT SELECT, INSERT, DELETE ON campus_tenant.service_notices, campus_tenant.saved_routes,
  campus_tenant.boarding_preferences, campus_tenant.notification_preferences TO :"tenant_role";
GRANT SELECT, INSERT, UPDATE ON campus_tenant.buses, campus_tenant.trips, campus_tenant.incidents,
  campus_tenant.announcements, campus_tenant.trip_stop_arrivals, campus_tenant.chat_members,
  campus_tenant.chat_messages, campus_tenant.chat_reports TO :"tenant_role";
GRANT USAGE ON SEQUENCE public.buses_id_seq, public.trips_id_seq, public.incidents_id_seq,
  public.service_notices_id_seq, public.chat_messages_id_seq, public.telemetry_samples_id_seq
  TO :"tenant_role";

-- Platform transport changes use these same scoped views in the transaction
-- that records an operator audit event.
GRANT SELECT, INSERT, UPDATE ON campus_tenant.routes, campus_tenant.assignments,
  campus_tenant.driver_notifications, campus_tenant.bus_live TO :"tenant_role", :"platform_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON campus_tenant.stops, campus_tenant.schedules
  TO :"tenant_role", :"platform_role";
GRANT USAGE ON SEQUENCE public.users_id_seq, public.routes_id_seq, public.assignments_id_seq,
  public.stops_id_seq, public.schedules_id_seq, public.announcements_id_seq,
  public.audit_events_id_seq, public.driver_notifications_id_seq TO :"tenant_role", :"platform_role";
GRANT SELECT, UPDATE (id) ON campus_tenant.users, campus_tenant.buses,
  campus_tenant.colleges TO :"platform_role";
GRANT SELECT ON campus_tenant.trips, campus_tenant.service_notices TO :"platform_role";

-- Platform directory, MFA, sign-in, lifecycle, analytics and retention. Only
-- the operator CLI can grant platform access or authorize MFA enrollment.
GRANT USAGE ON SCHEMA public TO :"tenant_role", :"platform_role";
GRANT SELECT ON schema_migrations, platform_admins, buses, routes, stops, schedules,
  service_notices, analytics_exclusion_audit TO :"platform_role";
GRANT SELECT, UPDATE (user_id) ON analytics_eligibility TO :"platform_role";
GRANT SELECT, INSERT ON audit_events, analytics_exclusion_audit, driver_notifications TO :"platform_role";
GRANT DELETE ON platform_enrollment_authorizations TO :"platform_role";
GRANT SELECT, UPDATE ON incidents, assignments, trips, bus_live, platform_enrollment_authorizations
  TO :"platform_role";
GRANT SELECT, INSERT, UPDATE ON colleges, users, announcements, founder_report_schedule TO :"platform_role";
GRANT SELECT, DELETE ON telemetry_samples, chat_messages, student_invitations TO :"platform_role";
GRANT SELECT, UPDATE, DELETE ON trip_stop_arrivals TO :"platform_role";
GRANT UPDATE ON account_password_links, analytics_campaign_attribution, meaningful_activity_days TO :"platform_role";
GRANT SELECT, INSERT, DELETE ON socket_tickets, account_password_links, analytics_consents,
  analytics_campaign_attribution, analytics_feature_days, meaningful_activity_days TO :"platform_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions, password_recovery, platform_mfa_challenges,
  platform_mfa_factors, platform_recovery_codes, analytics_exclusions, product_feedback TO :"platform_role";
GRANT USAGE ON SEQUENCE colleges_id_seq, platform_recovery_codes_id_seq TO :"platform_role";
COMMIT;
