import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as ioClient, type Socket } from 'socket.io-client';
import pg from 'pg';
import { loadConfig, type Config } from '../src/config.js';
import { createPool } from '../src/db.js';
import { createApp } from '../src/app.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { migrate } from '../src/cli/migrate.js';
import { hashPassword } from '../src/lib/passwords.js';

/**
 * Production trust boundary. Browsers reach the API only through the Vercel proxy, which adds the
 * proxy key. Sockets connect to the backend directly and never send the key. Health and readiness
 * stay open for platform probes. Everything else on /api is refused without the key.
 */

const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct-horse-1';
const proxyKey = randomBytes(32).toString('hex');
const wrongKey = randomBytes(32).toString('hex');

let config: Config;
let db: ReturnType<typeof createPool>;
let hub: LiveHub;
let server: Server;
let base: string;

async function get(path: string, headers: Record<string, string> = {}) {
  const r = await fetch(`${base}${path}`, { headers: { origin: ORIGIN, ...headers } });
  const body = await r.json().catch(() => null) as any;
  return { status: r.status, body };
}

async function login(headers: Record<string, string> = {}) {
  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ email: 'direct-student@x.test', password: PASSWORD, role: 'student' })
  });
  const setCookie = r.headers.get('set-cookie');
  return { status: r.status, cookie: setCookie ? setCookie.split(';')[0] : undefined, body: await r.json().catch(() => null) as any };
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: TEST_DB });
  await admin.connect();
  await admin.query('DROP SCHEMA IF EXISTS campus_authz CASCADE; DROP SCHEMA IF EXISTS campus_tenant CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await admin.end();
  await migrate(TEST_DB, false, () => undefined);

  const testConfig = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DB, APP_ORIGINS: ORIGIN, API_PROXY_SECRET: proxyKey });
  // The same settings, evaluated as production for the trust-boundary rules.
  config = { ...testConfig, env: 'production' };
  db = createPool(testConfig);
  const college = (await db.query("INSERT INTO colleges (slug, name) VALUES ('direct-campus', 'Direct campus') RETURNING id")).rows[0].id;
  await db.query(
    "INSERT INTO users (email, full_name, role, password_hash, college_id) VALUES ('direct-student@x.test', 'Direct student', 'student', $1, $2)",
    [await hashPassword(PASSWORD), college]
  );
  const httpServer = createServer();
  hub = attachRealtime(httpServer, { db, allowedOrigins: config.appOrigins });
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

describe('production API trust boundary', () => {
  it('refuses a direct API request with no proxy key', async () => {
    const r = await get('/api/config');
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('BACKEND_UNAVAILABLE');
  });

  it('refuses a direct API request with an incorrect proxy key, with the same response as a missing key', async () => {
    const missing = await get('/api/config');
    const wrong = await get('/api/config', { 'x-campusbus-proxy-key': wrongKey });
    expect(wrong.status).toBe(missing.status);
    expect(wrong.body).toEqual(missing.body);
  });

  it('serves the same request through the proxy with the correct key', async () => {
    const r = await get('/api/config', { 'x-campusbus-proxy-key': proxyKey });
    expect(r.status).toBe(200);
  });

  it('keeps readiness and health open for platform probes without a key', async () => {
    expect((await get('/api/ready')).status).toBe(200);
    expect((await get('/api/health')).status).toBe(200);
  });

  it('a forged client address without the proxy key does not get past the boundary', async () => {
    const r = await get('/api/config', { 'x-campusbus-client-ip': '198.51.100.9' });
    expect(r.status).toBe(503);
  });

  it('signs a student in through the proxy, and refuses the same sign-in without the key', async () => {
    expect((await login({ 'x-campusbus-proxy-key': proxyKey })).status).toBe(200);
    expect((await login()).status).toBe(503);
  });

  it('issues a socket ticket through the proxy, then connects a socket with no proxy key', async () => {
    const signed = await login({ 'x-campusbus-proxy-key': proxyKey });
    const ticketRes = await fetch(`${base}/api/auth/socket-ticket`, {
      method: 'POST',
      headers: {
        origin: ORIGIN, 'content-type': 'application/json', cookie: signed.cookie!,
        'x-csrf-token': signed.body.csrfToken, 'x-campusbus-proxy-key': proxyKey
      },
      body: '{}'
    });
    expect(ticketRes.status).toBe(201);
    const { ticket } = await ticketRes.json() as { ticket: string };
    const socket: Socket = ioClient(base, {
      path: '/socket.io', auth: { ticket }, extraHeaders: { origin: ORIGIN }, reconnection: false, transports: ['websocket']
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', (err) => reject(err));
    });
    expect(socket.connected).toBe(true);
    socket.close();
  });

  it('the proxy key never appears in an error body', async () => {
    const r = await fetch(`${base}/api/config`, { headers: { origin: ORIGIN, 'x-campusbus-proxy-key': wrongKey } });
    const text = await r.text();
    expect(text).not.toContain(proxyKey);
    expect(text).not.toContain(wrongKey);
  });
});
