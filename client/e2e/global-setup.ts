import pg from 'pg';

/** Resets the E2E database, applies migrations and loads the demo seed. Runs once per test run. */
export default async function globalSetup(): Promise<void> {
  const url = process.env.E2E_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_e2e';
  // The setup drops the target schema. Refuse even accidentally overridden real or remote databases.
  const target = new URL(url);
  if (!['postgres:', 'postgresql:'].includes(target.protocol)
      || !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)
      || target.search || !/^\/campusbus_e2e(?:_[a-z0-9_]+)?$/.test(target.pathname)) {
    throw new Error('Browser verification requires a dedicated loopback campusbus_e2e database.');
  }
  // Create the database on first use, via the maintenance database.
  const maintenance = new pg.Client({ connectionString: url.replace(/\/[^/?]+(\?|$)/, '/postgres$1') });
  await maintenance.connect();
  const dbName = new URL(url).pathname.slice(1);
  const exists = await maintenance.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
  if (exists.rowCount === 0) await maintenance.query(`CREATE DATABASE "${dbName.replace(/"/g, '')}"`);
  await maintenance.end();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query('DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await client.end();
  const { migrate } = await import('../../server/src/cli/migrate.ts');
  await migrate(url, false, () => undefined);
  const { seedDemo } = await import('../../server/src/cli/seed.ts');
  await seedDemo({ ...process.env, DATABASE_URL: url, NODE_ENV: 'development', DEMO_PASSWORD: 'demo-password-change-me' });
}
