import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as ioClient, type Socket } from 'socket.io-client';
import pg from 'pg';
import { loadConfig, type Config } from '../src/config.js';
import { createPool, listenerUrl, openListenerClient } from '../src/db.js';
import { createApp } from '../src/app.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { migrate } from '../src/cli/migrate.js';
import { hashPassword } from '../src/lib/passwords.js';
import { revokeAllUserSessions } from '../src/lib/sessions.js';

/**
 * The revocation listener needs a connection that keeps LISTEN registered. Neon's transaction-mode
 * pooler cannot, so the listener must use the direct endpoint. These tests check the URL rules and
 * that revocations still reach sockets when the listener runs on its own connection.
 */

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct-horse-1';
const proxyKey = randomBytes(32).toString('hex');

describe('listener URL', () => {
  it('removes the pooler suffix from a Neon pooled host', () => {
    expect(listenerUrl({ databaseUrl: 'postgres://u:p@ep-cool-1234-pooler.ap-southeast-1.aws.neon.tech/db?sslmode=require', databaseDirectUrl: undefined }))
      .toBe('postgres://u:p@ep-cool-1234.ap-southeast-1.aws.neon.tech/db?sslmode=require');
  });

  it('leaves a direct host unchanged', () => {
    expect(listenerUrl({ databaseUrl: 'postgres://u:p@ep-cool-1234.neon.tech/db', databaseDirectUrl: undefined }))
      .toBe('postgres://u:p@ep-cool-1234.neon.tech/db');
  });

  it('prefers an explicit direct URL', () => {
    expect(listenerUrl({ databaseUrl: 'postgres://u:p@ep-x-pooler.neon.tech/db', databaseDirectUrl: 'postgres://u:p@direct.example/db' }))
      .toBe('postgres://u:p@direct.example/db');
  });

  it('refuses a direct URL that is not a postgres URL', () => {
    expect(() => loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DB, DATABASE_DIRECT_URL: 'https://example.com' })).toThrow('DATABASE_DIRECT_URL');
  });
});

let config: Config;
let db: ReturnType<typeof createPool>;
let hub: LiveHub;
let server: Server;
let base: string;

async function call(path: string, opts: { method?: string; body?: unknown; cookie?: string; csrf?: string; ticket?: boolean } = {}) {
  const headers: Record<string, string> = { origin: ORIGIN, 'x-campusbus-proxy-key': proxyKey };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.csrf && opts.method && opts.method !== 'GET') headers['x-csrf-token'] = opts.csrf;
  const r = await fetch(base + path, { method: opts.method ?? 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const setCookie = r.headers.get('set-cookie');
  return { status: r.status, body: await r.json().catch(() => null) as any, cookie: setCookie ? setCookie.split(';')[0] : undefined };
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query('DROP SCHEMA IF EXISTS campus_authz CASCADE; DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await admin.end();
  await migrate(TEST_DB, false, () => undefined);
  config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DB, APP_ORIGINS: ORIGIN, API_PROXY_SECRET: proxyKey });
  db = createPool(config);
  const college = (await db.query("INSERT INTO colleges (slug, name) VALUES ('listener-campus', 'Listener campus') RETURNING id")).rows[0].id;
  await db.query(
    "INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ('listener-student@x.test', 'Listener student', 'student', $1, $2)",
    [await hashPassword(PASSWORD), college]
  );
  const httpServer = createServer();
  // The dedicated listener, as production uses it.
  hub = attachRealtime(httpServer, { db, allowedOrigins: config.appOrigins, listener: () => openListenerClient(config) });
  httpServer.on('request', createApp({ config, db, hub, releaseRevision: 'test' }));
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  server = httpServer;
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.end();
});

describe('revocation over the dedicated listener', () => {
  it('a revocation closes the student socket through the dedicated listener connection', async () => {
    const signed = await call('/api/auth/login', { method: 'POST', body: { email: 'listener-student@x.test', password: PASSWORD, role: 'student' } });
    expect(signed.status).toBe(200);
    const ticketRes = await call('/api/auth/socket-ticket', { method: 'POST', body: {}, cookie: signed.cookie, csrf: signed.body.csrfToken });
    expect(ticketRes.status).toBe(201);
    const socket: Socket = ioClient(base, {
      path: '/socket.io', auth: { ticket: ticketRes.body.ticket }, extraHeaders: { origin: ORIGIN }, reconnection: false, transports: ['websocket']
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', (err) => reject(err));
    });
    const userId = (await db.query("SELECT id FROM users WHERE email = 'listener-student@x.test'")).rows[0].id;
    await revokeAllUserSessions(db, userId);
    const started = Date.now();
    while (socket.connected && Date.now() - started < 3_000) await new Promise((resolve) => setTimeout(resolve, 50));
    expect(socket.connected).toBe(false);
    // Well under the 30 second sweep, so the listener, not the fallback, closed it.
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
