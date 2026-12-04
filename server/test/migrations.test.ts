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

  it('applies every migration once, in order', async () => {
    const applied = await migrate(MIGRATE_URL, false, () => undefined);
    expect(applied).toEqual(['001_init.sql', '002_password_recovery.sql']);
    const tables = await tableNames();
    expect(tables).toEqual(expect.arrayContaining(['users', 'sessions', 'buses', 'routes', 'trips', 'schema_migrations']));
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
    expect([...a, ...b].sort()).toEqual(['001_init.sql', '002_password_recovery.sql']);
    const c = new pg.Client({ connectionString: MIGRATE_URL });
    await c.connect();
    const { rows } = await c.query<{ n: number }>('SELECT count(*)::int AS n FROM schema_migrations');
    await c.end();
    expect(rows[0]!.n).toBe(2);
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
