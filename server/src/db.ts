import pg from 'pg';
import type { Config } from './config.js';
import { logger } from './lib/logger.js';

// BIGINT ids and sequence numbers fit safely in JS numbers (< 2^53) for this app.
pg.types.setTypeParser(20, (v) => Number(v));

export type Db = Pick<pg.Pool, 'query'>;
const tenantPools = new WeakMap<Db, pg.Pool>();
const scopes = new WeakMap<Db, { pool: pg.Pool; collegeId: number }>();

/** Partition runtime caches by pool and tenant; PoolClients never publish. */
export function collegeDbScope(db: Queryable): { pool: Db; collegeId: number } | undefined {
  return scopes.get(db);
}

/** Binds the query path to one college without retaining context on pooled connections. */
export function collegeDb(db: Db, collegeId: number): Db {
  return scopedDb(tenantPools.get(db) ?? db, collegeId);
}

/** Platform mutations need the same scoped views and a platform audit INSERT in one transaction. */
export function platformCollegeDb(db: Db, collegeId: number): Db {
  return scopedDb(db, collegeId);
}

function scopedDb(db: Db, collegeId: number): Db {
  if (!Number.isSafeInteger(collegeId) || collegeId < 1) throw new Error('Invalid college scope');
  const previous = scopes.get(db);
  if (previous && previous.collegeId !== collegeId) throw new Error('Cannot change college scope');
  const pool = previous?.pool ?? db as pg.Pool;
  const scoped: Db = {
    query: ((statement: string, values?: unknown[]) =>
      withTransaction(scoped, (client) => client.query(statement, values))) as Db['query']
  };
  scopes.set(scoped, { pool, collegeId });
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
      await client.query(
        "SELECT set_config('search_path', 'pg_catalog, campus_tenant', true), set_config('campusbus.college_id', $1, true)",
        [String(scope.collegeId)]
      );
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

type RuntimeConfig = Pick<Config, 'env' | 'databaseUrl' | 'tenantDatabaseUrl' | 'databaseDirectUrl' | 'databaseSsl' | 'databasePoolMax'>;

// Require the same database and endpoint (apart from Neon's direct/pooler
// suffix). Do not let URI parameters override the authenticated role or host.
function checkEndpoint(raw: string, reference: URL, owner: string): void {
  const url = new URL(raw);
  const endpoint = (u: URL) => u.hostname.replace(/-pooler(?=\.)/, '');
  if (endpoint(url) !== endpoint(reference) || (url.port || '5432') !== (reference.port || '5432') ||
      url.pathname !== reference.pathname || !owner || decodeURIComponent(url.username) !== owner ||
      ['user', 'host', 'port', 'database', 'options', 'service'].some(k => url.searchParams.has(k))) {
    throw new Error('Runtime URLs must use the same database and the expected login');
  }
}

async function verifyRuntimeRole(pool: pg.Pool, role: string, tenant: boolean) {
  const check = await pool.query<{ ok: boolean }>(`
    SELECT current_user = $1 AND session_user = current_user
       AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
       AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
       AND NOT has_database_privilege(current_database(), 'CREATE')
       AND NOT has_schema_privilege('public', 'CREATE')
       AND NOT has_schema_privilege('campus_tenant', 'CREATE')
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
}

/** One aggregate connection budget. LISTEN uses one additional direct connection. */
export async function openRuntimePools(config: RuntimeConfig) {
  const { tenantDatabaseUrl, databasePoolMax: max } = config;
  if (!tenantDatabaseUrl) {
    if (config.env === 'production') throw new Error('TENANT_DATABASE_URL is required in production');
    const db = createPool(config);
    return { db, close: () => db.end() };
  }
  const url = new URL(config.databaseUrl);
  const platformRole = decodeURIComponent(url.username);
  const tenantRole = decodeURIComponent(new URL(tenantDatabaseUrl).username);
  if (platformRole === tenantRole) throw new Error('Runtime roles must be distinct');
  checkEndpoint(config.databaseUrl, url, platformRole);
  checkEndpoint(listenerUrl(config), url, platformRole);
  checkEndpoint(tenantDatabaseUrl, url, tenantRole);
  const platformMax = Math.ceil(max / 3);
  const db = createPool({ ...config, databasePoolMax: platformMax });
  const tenant = createPool({ ...config, databaseUrl: tenantDatabaseUrl, databasePoolMax: max - platformMax });
  const close = async () => { await Promise.all([db.end(), tenant.end()]); };
  try {
    await Promise.all([verifyRuntimeRole(db, platformRole, false), verifyRuntimeRole(tenant, tenantRole, true)]);
    tenantPools.set(db, tenant);
    return { db, close };
  } catch (error) {
    await close();
    throw error;
  }
}
