import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { migrate } from '../src/cli/migrate.js';
import { seedDemo } from '../src/cli/seed.js';

const BASE = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const DB_NAME = 'campusbus_seed_test';
const url = new URL(BASE);
url.pathname = `/${DB_NAME}`;
const SEED_URL = url.toString();
const maintenance = new URL(BASE);
maintenance.pathname = '/postgres';
const DEMO = 'long-enough-demo-1';

async function recreate(): Promise<void> {
  const admin = new pg.Client({ connectionString: maintenance.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${DB_NAME}`);
  await admin.end();
  await migrate(SEED_URL, false, () => undefined);
}

async function count(sql: string): Promise<number> {
  const c = new pg.Client({ connectionString: SEED_URL });
  await c.connect();
  const { rows } = await c.query<{ n: number }>(sql);
  await c.end();
  return rows[0]!.n;
}

const env = (overrides: Record<string, string | undefined> = {}) => {
  const base: Record<string, string> = { NODE_ENV: 'development', DATABASE_URL: SEED_URL, DEMO_PASSWORD: DEMO };
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete base[k];
    else base[k] = v;
  }
  return base as NodeJS.ProcessEnv;
};

describe('development seed', () => {
  beforeAll(recreate);
  afterAll(async () => {
    const admin = new pg.Client({ connectionString: maintenance.toString() });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    await admin.end();
  });

  it('refuses to run in production', async () => {
    await expect(seedDemo(env({ NODE_ENV: 'production', DEMO_PASSWORD: undefined, COOKIE_SECURE: 'true', API_PROXY_SECRET: 'p'.repeat(40), PLATFORM_MFA_KEY: Buffer.alloc(32, 7).toString('base64'),  DATABASE_SSL: 'require', APP_ORIGINS: 'https://campus-bus.example.com' }))).rejects.toThrow(
      /Refusing to seed demonstration data/
    );
    expect(await count('SELECT count(*)::int AS n FROM users')).toBe(0);
  });

  it('refuses to run without an explicit DEMO_PASSWORD', async () => {
    await expect(seedDemo(env({ DEMO_PASSWORD: undefined }))).rejects.toThrow(/DEMO_PASSWORD is required/);
    expect(await count('SELECT count(*)::int AS n FROM users')).toBe(0);
  });

  it('creates demo accounts exactly once when two seeds run at the same time', async () => {
    const logs: unknown[][] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args);
    };
    try {
      await Promise.all([seedDemo(env()), seedDemo(env())]);
    } finally {
      console.log = original;
    }
    expect(await count('SELECT count(*)::int AS n FROM users')).toBe(4);
    expect(await count("SELECT count(*)::int AS n FROM users WHERE email LIKE '%@campusbus.test'")).toBe(4);
    const created = logs.filter((l) => String(l[0]).startsWith('Demo accounts created')).length;
    const skipped = logs.filter((l) => String(l[0]).startsWith('Demo data already present')).length;
    expect(created).toBe(1);
    expect(skipped).toBe(1);
  });

  it('refuses to add demo accounts to a database that already holds real accounts', async () => {
    await recreate();
    const c = new pg.Client({ connectionString: SEED_URL });
    await c.connect();
    await c.query(
      "INSERT INTO users (email, full_name, role, password_hash) VALUES ('real.admin@example.org', 'Real', 'admin', 'x')"
    );
    await c.end();
    await expect(seedDemo(env())).rejects.toThrow(/non-demo accounts/);
    expect(await count("SELECT count(*)::int AS n FROM users WHERE email LIKE '%@campusbus.test'")).toBe(0);
  });
});
