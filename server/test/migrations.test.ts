import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { migrate, migrationsDir } from '../src/cli/migrate.js';

const BASE = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const DB_NAME = 'campusbus_migrate_test';
const url = new URL(BASE);
url.pathname = `/${DB_NAME}`;
const MIGRATE_URL = url.toString();
const maintenance = new URL(BASE);
maintenance.pathname = '/postgres';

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
      expect(await migrate(MIGRATE_URL, false, () => undefined)).toEqual(['003_socket_tickets.sql', '004_college_ownership.sql', '005_college_query_boundary.sql', '006_trip_occupancy.sql', '007_saved_routes.sql', '008_boarding_preferences.sql', '009_trip_chat.sql', '010_announcement_reads.sql', '011_fleet_and_scheduled_trips.sql', '012_service_notices.sql', '013_notification_preferences.sql', '014_college_transport_settings.sql', '015_socket_ticket_college.sql', '016_driver_notifications.sql', '017_platform_admins.sql', '018_platform_mfa.sql', '019_platform_enrollment_authorizations.sql', '020_college_lifecycle.sql', '021_trip_end_reason.sql', '022_platform_session_timeouts.sql', '023_audit_entity_history.sql', '024_platform_operation_attribution.sql', '025_account_password_links.sql', '026_admin_archival.sql', '027_public_student_enrollment.sql', '028_driver_assignment_acknowledgement.sql', '029_password_recovery.sql']);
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
    expect([...a, ...b].sort()).toEqual(['001_init.sql', '002_password_recovery.sql', '003_socket_tickets.sql', '004_college_ownership.sql', '005_college_query_boundary.sql', '006_trip_occupancy.sql', '007_saved_routes.sql', '008_boarding_preferences.sql', '009_trip_chat.sql', '010_announcement_reads.sql', '011_fleet_and_scheduled_trips.sql', '012_service_notices.sql', '013_notification_preferences.sql', '014_college_transport_settings.sql', '015_socket_ticket_college.sql', '016_driver_notifications.sql', '017_platform_admins.sql', '018_platform_mfa.sql', '019_platform_enrollment_authorizations.sql', '020_college_lifecycle.sql', '021_trip_end_reason.sql', '022_platform_session_timeouts.sql', '023_audit_entity_history.sql', '024_platform_operation_attribution.sql', '025_account_password_links.sql', '026_admin_archival.sql', '027_public_student_enrollment.sql', '028_driver_assignment_acknowledgement.sql', '029_password_recovery.sql']);
    const c = new pg.Client({ connectionString: MIGRATE_URL });
    await c.connect();
    const { rows } = await c.query<{ n: number }>('SELECT count(*)::int AS n FROM schema_migrations');
    await c.end();
    expect(rows[0]!.n).toBe(29);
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
