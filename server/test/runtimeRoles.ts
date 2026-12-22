import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { openRuntimePools } from '../src/db.js';

// Only the fixture pool owns the schema. Exercise the HTTP and socket paths
// with actual PostgreSQL logins, including password authentication in CI.
export async function testRuntime(owner: pg.Pool, url: string) {
  const roles: string[] = [];
  async function login(kind: string) {
    const u = new URL(url);
    u.username = 'cb_' + kind + '_' + randomBytes(8).toString('hex');
    u.password = randomBytes(32).toString('hex');
    const role = pg.escapeIdentifier(u.username);
    await owner.query(`CREATE ROLE ${role} LOGIN NOINHERIT PASSWORD ${pg.escapeLiteral(u.password)}`);
    roles.push(role);
    return u;
  }
  async function cleanup() {
    for (const role of roles) {
      await owner.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
    }
  }
  try {
    const tenant = await login('tenant');
    const platform = await login('platform');
    const script = await readFile(new URL('../runtime-grants.sql', import.meta.url), 'utf8');
    await owner.query(script.replaceAll(':"tenant_role"', pg.escapeIdentifier(tenant.username))
      .replaceAll(':"platform_role"', pg.escapeIdentifier(platform.username)));
    const runtime = await openRuntimePools({
      env: 'test', databaseUrl: platform.href, tenantDatabaseUrl: tenant.href, databasePoolMax: 10, databaseSsl: false
    });
    return {
      db: runtime.db,
      close: async () => { await runtime.close(); await cleanup(); }
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
