import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import type { Db } from '../src/db.js';
import type { LiveHub } from '../src/realtime/hub.js';

/** A database stand-in that answers the three readiness queries with the given applied count. */
function fakeDb(applied: number, schemaTable = true): Db {
  return {
    query: async (sql: string, args?: unknown[]) => {
      if (sql.startsWith('SELECT 1')) return { rows: [{ '?column?': 1 }] };
      if (sql.includes('to_regclass')) return { rows: [{ ok: schemaTable }] };
      if (sql.includes('count(*)')) {
        expect(sql).toContain('version = ANY(');
        expect(args?.[0]).toEqual(expect.arrayContaining(['001_init.sql', '015_recovery_lifetime.sql']));
        return { rows: [{ n: applied }] };
      }
      throw new Error(`unexpected query: ${sql}`);
    }
  } as unknown as Db;
}

async function readyStatus(db: Db): Promise<{ status: number; body: Record<string, unknown> }> {
  const config = loadConfig({ DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/x' });
  const app = createApp({ config, db, hub: {} as LiveHub, limits: {} as never });
  const srv = createServer(app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const port = (srv.address() as AddressInfo).port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/ready`);
    expect(r.headers.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/);
    expect(r.headers.get('cache-control')).toBe('no-store');
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}

describe('readiness', () => {
  it('is ready when every migration file has been applied', async () => {
    const shipped = (await import('node:fs')).readdirSync(
      (await import('../src/cli/migrate.js')).migrationsDir
    ).filter((f) => f.endsWith('.sql')).length;
    const r = await readyStatus(fakeDb(shipped));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'ready' });
  });

  it('is not ready while a shipped migration is still pending', async () => {
    const r = await readyStatus(fakeDb(0));
    expect(r.status).toBe(503);
    expect(r.body.reason).toBe('migrations_pending');
  });

  it('reports a transient database failure as 503 without including driver error details', async () => {
    const db = { query: () => Promise.reject(new Error('internal diagnostic detail')) } as unknown as Db;
    expect(await readyStatus(db)).toEqual({ status: 503, body: { status: 'not_ready', reason: 'database_unavailable' } });
  });

  it('is not ready before the migration table exists', async () => {
    const r = await readyStatus(fakeDb(0, false));
    expect(r.status).toBe(503);
    expect(r.body.reason).toBe('migrations_not_applied');
  });
});
