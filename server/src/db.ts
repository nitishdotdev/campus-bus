import pg from 'pg';
import type { Config } from './config.js';
import { logger } from './lib/logger.js';

// BIGINT ids and sequence numbers fit safely in JS numbers (< 2^53) for this app.
pg.types.setTypeParser(20, (v) => Number(v));

export type Db = Pick<pg.Pool, 'query'>;
type Scope = { pool: pg.Pool; collegeId: number; loginBound: boolean };
const tenantPools = new WeakMap<Db, ReadonlyMap<number, pg.Pool>>();
const scopes = new WeakMap<Db, Scope>();
const boundTenantLogins = new WeakMap<Db, number>();

/** Partition runtime caches by pool and tenant; PoolClients never publish. */
export function collegeDbScope(db: Queryable): { pool: Db; collegeId: number } | undefined {
  return scopes.get(db);
}

/** True only for a wrapper created after verifying the authenticated database identity. */
export function isLoginBoundCollegeDb(db: Db, collegeId: number): boolean {
  const scope = scopes.get(db);
  return scope?.loginBound === true && scope.collegeId === collegeId;
}

/** Binds the query path to one college without retaining context on pooled connections. */
export function collegeDb(db: Db, collegeId: number): Db {
  const existing = scopes.get(db);
  if (existing) return scopedDb(db, collegeId, existing.loginBound);
  const bound = boundTenantLogins.get(db);
  if (bound !== undefined) {
    if (bound !== collegeId) throw new Error('Cannot change college scope');
    return scopedDb(db, collegeId, true);
  }
  const bindings = tenantPools.get(db);
  if (!bindings) return scopedDb(db, collegeId, false); // isolated owner-based local tests
  const pool = bindings.get(collegeId);
  if (!pool) throw new Error('No authorized database login for this college');
  return scopedDb(pool, collegeId, true);
}

/** Platform mutations need the same scoped views and a platform audit INSERT in one transaction. */
export function platformCollegeDb(db: Db, collegeId: number): Db {
  if (scopes.has(db) || boundTenantLogins.has(db)) throw new Error('Platform access requires an unscoped platform runtime database');
  return scopedDb(db, collegeId, false);
}

function scopedDb(db: Db, collegeId: number, loginBound: boolean): Db {
  if (!Number.isSafeInteger(collegeId) || collegeId < 1) throw new Error('Invalid college scope');
  const previous = scopes.get(db);
  if (previous && previous.collegeId !== collegeId) throw new Error('Cannot change college scope');
  const pool = previous?.pool ?? db as pg.Pool;
  const scoped: Db = {
    query: ((statement: string, values?: unknown[]) =>
      withTransaction(scoped, (client) => client.query(statement, values))) as Db['query']
  };
  scopes.set(scoped, { pool, collegeId, loginBound });
  return scoped;
}
export type Queryable = Pick<pg.Pool, 'query'> | pg.PoolClient;

/**
 * URL for the LISTEN connection. Neon's transaction-mode pooler cannot keep LISTEN registered, so the
 * listener uses the direct endpoint: DATABASE_DIRECT_URL when set, otherwise the main URL without "-pooler".
 */
export function listenerUrl(config: Pick<Config, 'databaseUrl' | 'databaseDirectUrl'>): string {
  if (config.databaseDirectUrl) return config.databaseDirectUrl;
  const url = new URL(config.databaseUrl);
  url.hostname = url.hostname.replace(/-pooler(?=\.)/, '');
  return url.toString();
}

/** A dedicated, long-lived connection for LISTEN. It is not taken from the pool. */
export async function openListenerClient(config: Pick<Config, 'databaseUrl' | 'databaseDirectUrl' | 'databaseSsl'>): Promise<{ client: pg.Client; close: () => void }> {
  const url = new URL(listenerUrl(config));
  if (config.databaseSsl) {
    for (const option of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']) url.searchParams.delete(option);
  }
  const client = new pg.Client({
    connectionString: url.toString(),
    ssl: config.databaseSsl ? { rejectUnauthorized: true } : undefined,
    application_name: 'campusbus-revocations',
    keepAlive: true,
    keepAliveInitialDelayMillis: 15_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 10_000
  });
  await client.connect();
  return { client, close: () => void client.end().catch(() => undefined) };
}

export function createPool(
  config: Pick<Config, 'databaseUrl' | 'databaseSsl'> & { databasePoolMax?: number },
  opts?: { statementTimeoutMs?: number }
): pg.Pool {
  const url = new URL(config.databaseUrl);
  if (config.databaseSsl) {
    // Connection-string SSL options can override node-postgres's explicit TLS settings.
    for (const option of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']) {
      url.searchParams.delete(option);
    }
  }
  const pool = new pg.Pool({
    connectionString: url.toString(),
    ssl: config.databaseSsl ? { rejectUnauthorized: true } : undefined,
    max: config.databasePoolMax ?? 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: opts?.statementTimeoutMs ?? 10_000,
    idle_in_transaction_session_timeout: 15_000
  });
  pool.on('error', (err) => {
    logger.warn({ err: String(err) }, 'idle database client error');
  });
  return pool;
}

/** Runs fn inside BEGIN/COMMIT, rolling back on any thrown error. */
export async function withTransaction<T>(db: Db, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const scope = scopes.get(db);
  const client = await (scope?.pool ?? db as pg.Pool).connect();
  let discard = false;
  let ended = false;
  try {
    await client.query('BEGIN');
    if (scope) {
      if (scope.loginBound) {
        // PostgreSQL resolves college identity from the authenticated session_user.
        // No application parameter can confer another college's privileges.
        await client.query("SET LOCAL search_path = pg_catalog, campus_tenant, pg_temp");
      } else {
        // Platform operators may explicitly scope their cross-college privilege.
        // This path is also retained for disposable owner-based developer fixtures.
        await client.query(
          "SELECT set_config('search_path', 'pg_catalog, campus_tenant, pg_temp', true), set_config('campusbus.college_id', $1, true)",
          [String(scope.collegeId)]
        );
      }
    }
    const result = await fn(client);
    // PostgreSQL ends an aborted transaction with a successful ROLLBACK command tag.
    const commit = await client.query('COMMIT');
    ended = true;
    if (commit.command === 'ROLLBACK') throw new Error('Transaction rolled back instead of committing');
    return result;
  } catch (err) {
    if (!ended) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Never return a connection with unknown transaction state to another request.
        discard = true;
      }
    }
    throw err;
  } finally {
    client.release(discard);
  }
}

type RuntimeConfig = Pick<Config, 'env' | 'databaseUrl' | 'tenantDatabaseUrl' | 'tenantDatabaseUrls' | 'databaseDirectUrl' | 'databaseSsl' | 'databasePoolMax'> & {
  /** Disposable test fixtures may reserve slots for externally provisioned test identities. */
  tenantPoolReserve?: number;
};

// Require the same database and endpoint (apart from Neon's direct/pooler
// suffix). Do not let URI parameters override the authenticated role or host.
function checkEndpoint(raw: string, reference: URL, owner: string): void {
  const url = new URL(raw);
  const endpoint = (u: URL) => u.hostname.replace(/-pooler(?=\.)/, '');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || endpoint(url) !== endpoint(reference) || (url.port || '5432') !== (reference.port || '5432') ||
      url.pathname !== reference.pathname || !owner || decodeURIComponent(url.username) !== owner ||
      ['user', 'host', 'port', 'database', 'options', 'service'].some(k => url.searchParams.has(k))) {
    throw new Error('Runtime URLs must use the same database and the expected login');
  }
}

async function verifyRuntimeRole(pool: pg.Pool, role: string, tenant: boolean): Promise<number | null> {
  const check = await pool.query<{ ok: boolean }>(`
    SELECT current_user = $1 AND session_user = current_user
       AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
       AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
       AND NOT has_database_privilege(current_database(), 'CREATE,TEMPORARY')
       AND NOT has_schema_privilege('public', 'CREATE')
       AND NOT has_schema_privilege('campus_tenant', 'CREATE')
       AND NOT EXISTS (SELECT FROM pg_namespace n WHERE has_schema_privilege(n.oid, 'CREATE'))
       AND NOT has_schema_privilege('campus_authz', 'USAGE,CREATE')
       AND NOT has_table_privilege('public.schema_migrations', 'INSERT,UPDATE,DELETE,TRUNCATE')
       AND NOT has_table_privilege('public.platform_admins', 'INSERT,UPDATE,DELETE,TRUNCATE')
       AND CASE WHEN $2 THEN
         NOT EXISTS (
           SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
             AND (has_any_column_privilege(c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
                  OR has_table_privilege(c.oid, 'DELETE,TRUNCATE,TRIGGER')))
         AND has_table_privilege('campus_tenant.buses', 'SELECT')
         AND has_function_privilege('campus_tenant.live_bus_projection_cached_v2(bigint,bigint,bigint,integer,uuid,timestamptz,timestamptz)', 'EXECUTE')
       ELSE has_table_privilege('public.schema_migrations', 'SELECT')
         AND has_table_privilege('public.sessions', 'INSERT')
       END AS ok
    FROM pg_roles r WHERE rolname = current_user`, [role, tenant]);
  if (!check.rows[0]?.ok) throw new Error('Unsafe or incomplete runtime database grants');
  const identity = await pool.query<{ college_id: number | null }>(
    'SELECT campus_tenant.college_id() AS college_id'
  );
  const bound = identity.rows[0]?.college_id ?? null;
  if (tenant ? (!Number.isSafeInteger(bound) || bound! < 1) : bound !== null) {
    throw new Error('Runtime database login does not have the required immutable binding');
  }
  return bound;
}

/** Standalone platform worker: only the restricted platform login, never a tenant or migration pool. */
export async function openPlatformRuntime(
  config: Pick<Config, 'databaseUrl' | 'databaseSsl' | 'databasePoolMax'>
): Promise<{ db: Db; close: () => Promise<void> }> {
  const url = new URL(config.databaseUrl);
  const role = decodeURIComponent(url.username);
  checkEndpoint(config.databaseUrl, url, role);
  if (!Number.isInteger(config.databasePoolMax) || config.databasePoolMax < 1 || config.databasePoolMax > 50) {
    throw new Error('Invalid platform database pool capacity');
  }
  const pool = createPool(config);
  try {
    await verifyRuntimeRole(pool, role, false);
    return { db: pool, close: () => pool.end() };
  } catch (error) {
    await pool.end();
    throw error;
  }
}

/**
 * A tenant worker opens only its one isolated login. It never accepts a
 * platform or migration URL, and the DB binding, not any request argument,
 * determines the worker's authorized college. The process launcher must give
 * this worker only that login and its mandatory non-privileged configuration.
 */
export async function openBoundTenantRuntime(
  config: Pick<Config, 'databaseUrl' | 'databaseSsl' | 'databasePoolMax'>,
  collegeId: number
): Promise<{ db: Db; close: () => Promise<void> }> {
  if (!Number.isSafeInteger(collegeId) || collegeId < 1) throw new Error('Invalid college scope');
  const url = new URL(config.databaseUrl);
  const role = decodeURIComponent(url.username);
  checkEndpoint(config.databaseUrl, url, role);
  if (!Number.isInteger(config.databasePoolMax) || config.databasePoolMax < 1 || config.databasePoolMax > 50) {
    throw new Error('Invalid tenant database pool capacity');
  }
  const pool = createPool(config);
  try {
    if (await verifyRuntimeRole(pool, role, true) !== collegeId) {
      throw new Error('Configured tenant does not match authenticated database login binding');
    }
    boundTenantLogins.set(pool, collegeId);
    return { db: collegeDb(pool, collegeId), close: () => pool.end() };
  } catch (error) {
    await pool.end();
    throw error;
  }
}

/**
 * One aggregate connection budget, plus one direct LISTEN connection.
 * Each tenant pool authenticates as an immutable database login bound to one
 * college. The map is operator configuration, never supplied by a request.
 */
export async function openRuntimePools(config: RuntimeConfig) {
  const { tenantDatabaseUrl, tenantDatabaseUrls, databasePoolMax: max } = config;
  const reserve = config.tenantPoolReserve ?? 0;
  if (!Number.isInteger(reserve) || reserve < 0 || (reserve && config.env !== 'test')) {
    throw new Error('Additional runtime role provisioning is available only to disposable test fixtures');
  }
  if (tenantDatabaseUrl && tenantDatabaseUrls) throw new Error('Configure TENANT_DATABASE_URL or TENANT_DATABASE_URLS, not both');
  const entries: [number | null, string][] = tenantDatabaseUrls
    ? Object.entries(tenantDatabaseUrls).map(([id, url]) => [Number(id), url])
    : tenantDatabaseUrl ? [[null, tenantDatabaseUrl]] : [];
  if (entries.length === 0) {
    if (config.env === 'production') throw new Error('TENANT_DATABASE_URL or TENANT_DATABASE_URLS is required in production');
    const db = createPool(config);
    return { db, close: () => db.end(), registerTenant: async (_collegeId: number, _raw: string) => {
      throw new Error('Runtime role registration requires restricted tenant identities');
    } };
  }
  if (entries.length + reserve >= max || entries.some(([id]) => id !== null && (!Number.isSafeInteger(id) || id < 1))) {
    throw new Error('Invalid tenant bindings or insufficient aggregate database connection budget');
  }
  const reference = new URL(config.databaseUrl);
  const platformRole = decodeURIComponent(reference.username);
  checkEndpoint(config.databaseUrl, reference, platformRole);
  checkEndpoint(listenerUrl(config), reference, platformRole);
  const roles = new Set([platformRole]);
  for (const [, raw] of entries) {
    const role = decodeURIComponent(new URL(raw).username);
    if (roles.has(role)) throw new Error('Runtime roles must be distinct');
    roles.add(role);
    checkEndpoint(raw, reference, role);
  }

  const platformMax = Math.min(Math.ceil(max / 3), max - entries.length - reserve);
  const db = createPool({ ...config, databasePoolMax: platformMax });
  const tenantMax = max - platformMax - reserve;
  const pools = entries.map(([collegeId, raw], i) => ({
    collegeId,
    role: decodeURIComponent(new URL(raw).username),
    pool: createPool({ ...config, databaseUrl: raw,
      databasePoolMax: Math.floor(tenantMax / entries.length) + (i < tenantMax % entries.length ? 1 : 0) })
  }));
  const additionalPools = new Set<pg.Pool>();
  const close = async () => { await Promise.all([db.end(), ...pools.map(({ pool }) => pool.end()), ...Array.from(additionalPools, pool => pool.end())]); };
  try {
    await verifyRuntimeRole(db, platformRole, false);
    const bindings = new Map<number, pg.Pool>();
    for (const { collegeId, role, pool } of pools) {
      const bound = await verifyRuntimeRole(pool, role, true);
      if (bound === null || (collegeId !== null && bound !== collegeId) || bindings.has(bound)) {
        throw new Error('Configured tenant does not match authenticated database login binding');
      }
      bindings.set(bound, pool);
      boundTenantLogins.set(pool, bound);
    }
    // A release cannot silently route an unbound college through the platform
    // pool. Newly enrolled colleges require an owner-provisioned login and a
    // credential-map update before operation.
    if (config.env === 'production') {
      const { rows } = await db.query<{ id: number }>("SELECT id FROM public.colleges");
      if (rows.some(({ id }) => !bindings.has(id))) {
        throw new Error('An existing college has no authorized tenant database login');
      }
    }
    tenantPools.set(db, bindings);

    // The actual application has no credential-bearing onboarding route. An
    // operator provisions a new production college's role out-of-process and
    // restarts with the updated credential map. Tests alone may register a
    // freshly provisioned role in reserved slots without restarting fixtures.
    const pendingIds = new Set<number>();
    const registerTenant = async (collegeId: number, raw: string): Promise<void> => {
      if (config.env !== 'test' || additionalPools.size >= reserve ||
          !Number.isSafeInteger(collegeId) || collegeId < 1 ||
          bindings.has(collegeId) || pendingIds.has(collegeId)) {
        throw new Error('Tenant registration unavailable or insufficient reserved database connections');
      }
      const role = decodeURIComponent(new URL(raw).username);
      if (!role || roles.has(role)) throw new Error('Runtime roles must be distinct');
      checkEndpoint(raw, reference, role);
      const pool = createPool({ ...config, databaseUrl: raw, databasePoolMax: 1 });
      additionalPools.add(pool);
      pendingIds.add(collegeId);
      roles.add(role);
      try {
        if (await verifyRuntimeRole(pool, role, true) !== collegeId) {
          throw new Error('Configured tenant does not match authenticated database login binding');
        }
        bindings.set(collegeId, pool);
        boundTenantLogins.set(pool, collegeId);
      } catch (error) {
        additionalPools.delete(pool);
        roles.delete(role);
        await pool.end();
        throw error;
      } finally {
        pendingIds.delete(collegeId);
      }
    };
    return { db, close, registerTenant };
  } catch (error) {
    await close();
    throw error;
  }
}
