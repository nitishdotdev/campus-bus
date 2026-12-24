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
      // Fixture mappings are owner-only; remove exactly this helper's login.
      await owner.query('DELETE FROM campus_authz.runtime_identities WHERE login_name::text = $1',
        [role.slice(1, -1)]);
      await owner.query(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
    }
  }
  try {
    const tenant = await login('tenant');
    const platform = await login('platform');
    const script = await readFile(new URL('../runtime-grants.sql', import.meta.url), 'utf8');
    const grant = async (tenantUrl: URL, collegeId: number) => owner.query(script
      .replaceAll(':"tenant_role"', pg.escapeIdentifier(tenantUrl.username))
      .replaceAll(':"platform_role"', pg.escapeIdentifier(platform.username))
      .replaceAll(":'tenant_role'", pg.escapeLiteral(tenantUrl.username))
      .replaceAll(":'platform_role'", pg.escapeLiteral(platform.username))
      .replaceAll(":'tenant_college_id'", pg.escapeLiteral(String(collegeId))));
    const college = await owner.query<{ id: string }>("SELECT id FROM public.colleges WHERE slug = 'existing-campus'");
    const firstCollegeId = Number(college.rows[0]!.id);
    await grant(tenant, firstCollegeId);
    const runtime = await openRuntimePools({
      env: 'test', databaseUrl: platform.href, tenantDatabaseUrls: { [String(firstCollegeId)]: tenant.href },
      databasePoolMax: 10, databaseSsl: false, tenantPoolReserve: 3
    });
    return {
      db: runtime.db,
      // Only synthetic fixture owner provisions roles after creating a college.
      // Production provisioning requires a separate owner job and configuration.
      provisionCollege: async (collegeId: number) => {
        const next = await login('tenant');
        await grant(next, collegeId);
        await runtime.registerTenant(collegeId, next.href);
      },
      close: async () => { await runtime.close(); await cleanup(); }
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
