import pg from 'pg';
import type { Config } from './config.js';
import { logger } from './lib/logger.js';

// BIGINT ids and sequence numbers fit safely in JS numbers (< 2^53) for this app.
pg.types.setTypeParser(20, (v) => Number(v));

export type Db = Pick<pg.Pool, 'query'>;
const scopes = new WeakMap<Db, { pool: pg.Pool; collegeId: number }>();

/** Partition runtime caches by pool and tenant; PoolClients never publish. */
export function collegeDbScope(db: Queryable): { pool: Db; collegeId: number } | undefined {
  return scopes.get(db);
}

/** Binds the query path to one college without retaining context on pooled connections. */
export function collegeDb(db: Db, collegeId: number): Db {
  const pool = scopes.get(db)?.pool ?? db as pg.Pool;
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
