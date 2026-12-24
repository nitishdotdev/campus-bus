import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, rm, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { purgeExpired } from '../src/services/retention.js';
import { migrate, migrationsDir } from '../src/cli/migrate.js';

const BASE = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const DB_NAME = 'campusbus_migrate_test';
const url = new URL(BASE);
url.pathname = `/${DB_NAME}`;
const MIGRATE_URL = url.toString();
const maintenance = new URL(BASE);
maintenance.pathname = '/postgres';

async function migrationFiles() {
  const files = (await readdir(migrationsDir)).filter(name => /^\d{3}_.+\.sql$/.test(name)).sort();
  expect(files).toEqual(['001_init.sql', '002_password_recovery.sql', '003_socket_tickets.sql', '004_college_ownership.sql', '005_college_query_boundary.sql', '006_trip_occupancy.sql', '007_saved_routes.sql', '008_boarding_preferences.sql', '009_trip_chat.sql', '010_announcement_reads.sql', '011_fleet_and_scheduled_trips.sql', '012_service_notices.sql', '013_notification_preferences.sql', '014_college_transport_settings.sql', '015_socket_ticket_college.sql', '016_driver_notifications.sql', '017_platform_admins.sql', '018_platform_mfa.sql', '019_platform_enrollment_authorizations.sql', '020_college_lifecycle.sql', '021_trip_end_reason.sql', '022_platform_session_timeouts.sql', '023_audit_entity_history.sql', '024_platform_operation_attribution.sql', '025_account_password_links.sql', '026_admin_archival.sql', '027_public_student_enrollment.sql', '028_driver_assignment_acknowledgement.sql', '029_password_recovery.sql', '030_trip_stop_departure.sql', '031_feedback.sql', '032_meaningful_activity.sql', '033_analytics_consent.sql', '034_founder_report_schedule.sql', '035_analytics_feature_usage.sql', '036_analytics_campaign_attribution.sql', '037_analytics_exclusions.sql', '038_trip_stop_arrivals.sql', '039_segment_eligibility.sql', '040_live_bus_projection.sql', '041_eta_history_epochs.sql', '042_eta_least_privilege_and_perf.sql', '043_membership_transfers.sql', '044_runtime_boundary.sql', '045_login_bound_tenants.sql']);
  expect(files.map(file => Number(file.slice(0, 3)))).toEqual(files.map((_, i) => i + 1));
  return files;
}

async function resetDatabase(): Promise<void> {
  const admin = new pg.Client({ connectionString: maintenance.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${DB_NAME}`);
  await admin.end();
}

async function tableNames(): Promise<string[]> {
  const c = new pg.Client({ connectionString: MIGRATE_URL });
  await c.connect();
  const { rows } = await c.query<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name"
  );
  await c.end();
  return rows.map((r) => r.table_name);
}

describe('migrations', () => {
  beforeAll(resetDatabase);
  afterAll(async () => {
    const admin = new pg.Client({ connectionString: maintenance.toString() });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    await admin.end();
  });

  it('applies the new migration after the existing schema and preserves users', async () => {
    const previous = await mkdtemp(path.join(tmpdir(), 'cb-previous-schema-'));
    const client = new pg.Client({ connectionString: MIGRATE_URL });
    try {
      for (const migration of ['001_init.sql', '002_password_recovery.sql']) {
        await copyFile(path.join(migrationsDir, migration), path.join(previous, migration));
      }
      expect(await migrate(MIGRATE_URL, false, () => undefined, previous)).toEqual(['001_init.sql', '002_password_recovery.sql']);
      await client.connect();
      await client.query(
        "INSERT INTO users (email, full_name, role, password_hash) VALUES ('existing@t.test', 'Existing user', 'student', 'unused-test-hash')"
      );
      // Upgrade a database that has already served trips on 029, not just an empty migration fixture.
      const beforeDeparture = (await readdir(migrationsDir)).filter(name => /^0(?:0[3-9]|1[0-9]|2[0-9])_.*\.sql$/.test(name)).sort();
      for (const name of beforeDeparture) await copyFile(path.join(migrationsDir, name), path.join(previous, name));
      expect(await migrate(MIGRATE_URL, false, () => undefined, previous)).toEqual(['003_socket_tickets.sql', '004_college_ownership.sql', '005_college_query_boundary.sql', '006_trip_occupancy.sql', '007_saved_routes.sql', '008_boarding_preferences.sql', '009_trip_chat.sql', '010_announcement_reads.sql', '011_fleet_and_scheduled_trips.sql', '012_service_notices.sql', '013_notification_preferences.sql', '014_college_transport_settings.sql', '015_socket_ticket_college.sql', '016_driver_notifications.sql', '017_platform_admins.sql', '018_platform_mfa.sql', '019_platform_enrollment_authorizations.sql', '020_college_lifecycle.sql', '021_trip_end_reason.sql', '022_platform_session_timeouts.sql', '023_audit_entity_history.sql', '024_platform_operation_attribution.sql', '025_account_password_links.sql', '026_admin_archival.sql', '027_public_student_enrollment.sql', '028_driver_assignment_acknowledgement.sql', '029_password_recovery.sql']);
      const fixture = await client.query<{ id: string; college_id: string }>(`
        WITH driver AS (
          INSERT INTO users (email, full_name, role, password_hash)
          VALUES ('departure-driver@t.test', 'Migration driver', 'driver', 'unused-test-hash') RETURNING id
        ), bus AS (
          INSERT INTO buses (code, capacity) VALUES ('MIGRATION-030', 25) RETURNING id
        ), route AS (
          INSERT INTO routes (code, name) VALUES ('MIGRATION-030', 'Migration route') RETURNING id
        ), assignment AS (
          INSERT INTO assignments (driver_id, bus_id, route_id)
          SELECT driver.id, bus.id, route.id FROM driver, bus, route RETURNING *
        )
        INSERT INTO trips (assignment_id, driver_id, bus_id, route_id, source, status, next_stop_index)
        SELECT id, driver_id, bus_id, route_id, 'production', 'active', 1 FROM assignment RETURNING id, college_id
      `);
      const pending = (await migrationFiles()).filter(name => name >= '030_');
      expect(await migrate(MIGRATE_URL, false, () => undefined)).toEqual(pending);
      const trip = fixture.rows[0]!;
      await client.query("SELECT set_config('campusbus.college_id', $1, false)", [trip.college_id]);
      expect((await client.query('SELECT all_stops_confirmed FROM campus_tenant.trips WHERE id = $1', [trip.id])).rows)
        .toEqual([{ all_stops_confirmed: false }]);
      await client.query(`
        INSERT INTO campus_tenant.trip_stop_arrivals
          (trip_id, route_id, position, stop_id, arrived_at, previous_stop_id, segment_seconds, previous_dwell_seconds)
        SELECT id, route_id, n, 100+n, now() - interval '7 days' + interval '5 minutes' + (n-1) * interval '10 minutes',
               CASE WHEN n > 0 THEN 99+n END, CASE WHEN n > 0 THEN 600 END, CASE WHEN n > 0 THEN 45 END
        FROM campus_tenant.trips CROSS JOIN generate_series(0, 2) n WHERE id = $1
      `, [trip.id]);
      const live = await client.query(`
        INSERT INTO public.bus_live (bus_id, route_id, trip_id, trip_active, source, lat, lng, recorded_at, received_at)
        SELECT bus_id, route_id, id, true, 'production', 28.6, 77.4, NOW(), NOW() FROM public.trips WHERE id = $1
        ON CONFLICT (bus_id) DO UPDATE SET route_id = EXCLUDED.route_id, trip_id = EXCLUDED.trip_id,
          trip_active = true, source = 'production', lat = EXCLUDED.lat, lng = EXCLUDED.lng,
          recorded_at = NOW(), received_at = NOW()
        RETURNING bus_id
      `, [trip.id]);
      const [bus] = live.rows;
      const projected = 'SELECT bus_id, audience_driver_id FROM campus_tenant.live_bus_projection_v1 WHERE bus_id = $1';
      expect((await client.query(projected, [bus.bus_id])).rows).toEqual([
        expect.objectContaining({ bus_id: bus.bus_id, audience_driver_id: expect.anything() })
      ]);
      const evidence = 'SELECT position, segment_seconds, previous_dwell_seconds FROM campus_tenant.trip_stop_arrivals ORDER BY position';
      await client.query("SELECT set_config('campusbus.college_id', '999999', false)");
      expect((await client.query(evidence)).rows).toEqual([]);
      expect((await client.query(projected, [bus.bus_id])).rows).toEqual([]);
      await client.query("SELECT set_config('campusbus.college_id', $1, false)", [trip.college_id]);
      await purgeExpired(client, 7);
      expect((await client.query(evidence)).rows).toEqual([
        { position: 1, segment_seconds: null, previous_dwell_seconds: null },
        { position: 2, segment_seconds: 600, previous_dwell_seconds: 45 }
      ]);
      const scoped = 'SELECT status, next_stop_index, departed_stop_index FROM campus_tenant.trips WHERE id = $1';
      expect((await client.query(scoped, [trip.id])).rows).toEqual([
        { status: 'active', next_stop_index: 1, departed_stop_index: null }
      ]);
      const write = await client.query('UPDATE campus_tenant.trips SET departed_stop_index = 0 WHERE id = $1', [trip.id]);
      expect(write.rowCount).toBe(1);
      // The previous backend's ordinary cursor write remains compatible with the additive column.
      expect((await client.query('UPDATE campus_tenant.trips SET next_stop_index = 2 WHERE id = $1', [trip.id])).rowCount).toBe(1);
      expect((await client.query(scoped, [trip.id])).rows).toEqual([
        { status: 'active', next_stop_index: 2, departed_stop_index: 0 }
      ]);
      const tables = await tableNames();
      expect(tables).toEqual(expect.arrayContaining(['users', 'sessions', 'buses', 'routes', 'trips', 'socket_tickets', 'schema_migrations']));
      const existing = await client.query("SELECT full_name FROM users WHERE email = 'existing@t.test'");
      expect(existing.rows).toEqual([{ full_name: 'Existing user' }]);
    } finally {
      await client.end();
      await rm(previous, { recursive: true, force: true });
    }
  });

  it('is idempotent: a second run applies nothing and leaves the schema unchanged', async () => {
    const before = await tableNames();
    const logs: string[] = [];
    const applied = await migrate(MIGRATE_URL, false, (line: string) => logs.push(line));
    expect(applied).toEqual([]);
    expect(logs).toContain('schema is up to date');
    expect(await tableNames()).toEqual(before);
  });

  it('applies each migration exactly once when two migrators start at the same time', async () => {
    await resetDatabase();
    const [a, b] = await Promise.all([
      migrate(MIGRATE_URL, false, () => undefined),
      migrate(MIGRATE_URL, false, () => undefined)
    ]);
    const expected = await migrationFiles();
    expect([...a, ...b].sort()).toEqual(expected);
    const c = new pg.Client({ connectionString: MIGRATE_URL });
    await c.connect();
    const { rows } = await c.query<{ n: number }>('SELECT count(*)::int AS n FROM schema_migrations');
    await c.end();
    expect(rows[0]!.n).toBe(expected.length);
  });

  it('rolls back a failing migration completely and applies nothing after it', async () => {
    await resetDatabase();
    const dir = await mkdtemp(path.join(tmpdir(), 'cb-migrations-'));
    try {
      await copyFile(path.join(migrationsDir, '001_init.sql'), path.join(dir, '001_init.sql'));
      await writeFile(
        path.join(dir, '002_broken.sql'),
        'CREATE TABLE should_not_survive (id INT);\nALTER TABLE no_such_table ADD COLUMN x INT;\n'
      );
      await writeFile(path.join(dir, '003_after.sql'), 'CREATE TABLE never_created (id INT);\n');
      await expect(migrate(MIGRATE_URL, false, () => undefined, dir)).rejects.toThrow(/002_broken\.sql failed/);
      const tables = await tableNames();
      expect(tables).toContain('users');
      expect(tables).not.toContain('should_not_survive');
      expect(tables).not.toContain('never_created');
      const c = new pg.Client({ connectionString: MIGRATE_URL });
      await c.connect();
      const { rows } = await c.query<{ version: string }>('SELECT version FROM schema_migrations ORDER BY version');
      await c.end();
      expect(rows.map((r) => r.version)).toEqual(['001_init.sql']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
