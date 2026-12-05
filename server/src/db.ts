import pg from 'pg';
import type { Config } from './config.js';

// BIGINT ids and sequence numbers fit safely in JS numbers (< 2^53) for this app.
pg.types.setTypeParser(20, (v) => Number(v));

export type Db = pg.Pool;
export type Queryable = Pick<pg.Pool, 'query'> | pg.PoolClient;

export function createPool(config: Pick<Config, 'databaseUrl' | 'databaseSsl'>): Db {
  const url = new URL(config.databaseUrl);
  if (config.databaseSsl) {
    // Connection-string SSL options can override node-postgres's explicit TLS settings.
    for (const option of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']) {
      url.searchParams.delete(option);
    }
  }
  return new pg.Pool({
    connectionString: url.toString(),
    ssl: config.databaseSsl ? { rejectUnauthorized: true } : undefined,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 10_000
  });
}

/** Runs fn inside BEGIN/COMMIT, rolling back on any thrown error. */
export async function withTransaction<T>(db: Db, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
