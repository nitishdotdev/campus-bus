import pg from 'pg';

/** Resets the E2E database, applies migrations and loads the demo seed. Runs once per test run. */
export default async function globalSetup(): Promise<void> {
  const url = process.env.E2E_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_e2e';
  // Create the database on first use, via the maintenance database.
  const maintenance = new pg.Client({ connectionString: url.replace(/\/[^/?]+(\?|$)/, '/postgres$1') });
  await maintenance.connect();
  const dbName = new URL(url).pathname.slice(1);
  const exists = await maintenance.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
  if (exists.rowCount === 0) await maintenance.query(`CREATE DATABASE "${dbName.replace(/"/g, '')}"`);
  await maintenance.end();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query('DROP SCHEMA IF EXISTS campus_authz CASCADE; DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await client.end();
  const { migrate } = await import('../../server/src/cli/migrate.ts');
  await migrate(url, false, () => undefined);
  const { seedDemo } = await import('../../server/src/cli/seed.ts');
  await seedDemo({ ...process.env, DATABASE_URL: url, NODE_ENV: 'development', DEMO_PASSWORD: 'demo-password-change-me' });
  // Only this reset, synthetic E2E database has an opted-in public enrollment fixture. Not part of migrations or demo seeding.
  const fixture = new pg.Client({ connectionString: url });
  await fixture.connect();
  try { await fixture.query("UPDATE colleges SET public_student_enrollment = true WHERE slug = 'existing-campus'"); }
  finally { await fixture.end(); }

}
