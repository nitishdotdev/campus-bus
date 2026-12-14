import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { migrate } from '../src/cli/migrate.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { createPlatformSession, createSession, SESSION_COOKIE } from '../src/lib/sessions.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';
import { purgeExpired } from '../src/services/retention.js';

const maintenance = new URL(process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test');
maintenance.pathname = '/postgres';
const database = new URL(maintenance);
database.pathname = '/campusbus_feedback_test';
const origin = 'http://localhost:5173';
type Session = { token: string; csrfToken: string };
let db: ReturnType<typeof createPool>;
let hub: LiveHub;
let server: Server;
let base: string;
let authorId: number;
let author: Session;
let owner: Session;
let collegeOwner: Session;
let feedbackId: number;

async function adminQuery(sql: string) {
  const c = new pg.Client({ connectionString: maintenance.href });
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
}

function call(path: string, method = 'GET', session?: Session, data?: unknown, csrf = true) {
  return fetch(base + path, {
    method,
    headers: {
      origin,
      ...(session ? { cookie: `${SESSION_COOKIE}=${session.token}` } : {}),
      ...(session && csrf ? { 'x-csrf-token': session.csrfToken } : {}),
      ...(data !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
  });
}

describe('database-backed founder feedback', () => {
  beforeAll(async () => {
    await adminQuery('DROP DATABASE IF EXISTS campusbus_feedback_test WITH (FORCE)');
    await adminQuery('CREATE DATABASE campusbus_feedback_test');
    await migrate(database.href, false, () => undefined);
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: database.href, APP_ORIGINS: origin });
    db = createPool(config);
    const one = (await db.query<{ id: number }>("SELECT id FROM public.colleges WHERE slug = 'existing-campus'")).rows[0]!.id;
    const two = (await db.query<{ id: number }>("INSERT INTO public.colleges (slug, name) VALUES ('feedback-campus','Feedback College') RETURNING id")).rows[0]!.id;
    const users = await db.query<{ id: number }>(`
      INSERT INTO public.users (email, full_name, role, password_hash, college_id) VALUES
      ('writer@feedback.test', 'Fixture Student', 'student', 'unused-test-hash', $1),
      ('owner@feedback.test', 'Fixture Owner', 'admin', 'unused-test-hash', $2)
      RETURNING id`, [one, two]);
    authorId = users.rows[0]!.id;
    const ownerId = users.rows[1]!.id;
    await db.query('INSERT INTO public.platform_admins (user_id) VALUES ($1)', [ownerId]);
    author = await createSession(db, authorId, 60_000, 'college');
    collegeOwner = await createSession(db, ownerId, 60_000, 'college');
    owner = await createPlatformSession(db, ownerId, new Date());
    server = createServer();
    hub = attachRealtime(server, { db, allowedOrigins: config.appOrigins });
    server.on('request', createApp({ config, db, hub }));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    hub?.close?.();
    if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await db?.end();
    await adminQuery('DROP DATABASE IF EXISTS campusbus_feedback_test WITH (FORCE)');
  });

  it('requires an active college session and CSRF; rejects overposting and hidden control characters', async () => {
    const valid = { category: 'bug', message: 'Route list is not updating.' };
    expect((await call('/api/feedback', 'POST', undefined, valid)).status).toBeGreaterThanOrEqual(400);
    expect((await call('/api/feedback', 'POST', author, valid, false)).status).toBe(403);
    expect((await call('/api/feedback', 'POST', author, { ...valid, submittedBy: 99 })).status).toBe(400);
    expect((await call('/api/feedback', 'POST', author, { ...valid, message: 'Hello\u0000 campus feedback' })).status).toBe(400);
    expect((await call('/api/feedback', 'POST', owner, valid)).status).toBe(403);
  });

  it('stores text and rating but exposes no submitter fields; ordinary college admins cannot read the inbox', async () => {
    const storedText = 'Route list is not updating.';
    const response = await call('/api/feedback', 'POST', author, {
      category: 'bug', message: ` ${storedText}  `, rating: 2
    });
    expect(response.status).toBe(201);
    feedbackId = (await response.json() as { id: number }).id;
    expect((await call('/api/super-admin/feedback', 'GET', collegeOwner)).status).toBe(403);
    expect((await call('/api/super-admin/feedback', 'GET', author)).status).toBe(403);
    const inbox = await call('/api/super-admin/feedback?status=open&limit=1', 'GET', owner);
    expect(inbox.headers.get('cache-control')).toContain('no-store');
    expect(await inbox.json()).toEqual({
      items: [{ id: feedbackId, category: 'bug', message: storedText, rating: 2, status: 'open', createdAt: expect.any(String) }],
      total: 1, offset: 0, limit: 1
    });
    expect((await call('/api/super-admin/feedback?limit=51', 'GET', owner)).status).toBe(400);
  });

  it('allows only platform moderation and filters by status; purges expired feedback', async () => {
    const path = `/api/super-admin/feedback/${feedbackId}`;
    expect((await call(path, 'PATCH', collegeOwner, { status: 'resolved' })).status).toBe(403);
    expect((await call(path, 'PATCH', owner, { status: 'resolved' }, false)).status).toBe(403);
    await db.query("UPDATE public.sessions SET last_active_at = now() - interval '2 minutes' WHERE scope = 'platform'");
    const lastActive = async () => (await db.query<{ last_active_at: Date }>(
      "SELECT last_active_at FROM public.sessions WHERE scope = 'platform'")).rows[0]!.last_active_at.getTime();
    const before = await lastActive();
    expect((await call('/api/super-admin/feedback', 'GET', owner)).status).toBe(200);
    expect(await lastActive()).toBe(before); // Background reads must not extend a platform session.
    const done = await call(path, 'PATCH', owner, { status: 'resolved' });
    expect(await lastActive()).toBeGreaterThan(before);
    expect(await done.json()).toEqual({ id: feedbackId, status: 'resolved' });
    expect(await (await call('/api/super-admin/feedback', 'GET', owner)).json()).toMatchObject({ total: 0 });
    expect(await (await call('/api/super-admin/feedback?status=resolved', 'GET', owner)).json()).toMatchObject({ total: 1 });
    await db.query("UPDATE public.product_feedback SET created_at = now() - interval '91 days' WHERE id = $1", [feedbackId]);
    expect(await (await call('/api/super-admin/feedback?status=all', 'GET', owner)).json()).toMatchObject({ total: 0 });
    await purgeExpired(db, 7);
    expect((await db.query('SELECT id FROM public.product_feedback WHERE id = $1', [feedbackId])).rowCount).toBe(0);
  });

  it('enforces persisted daily count even after content withdrawal, scoped to the caller', async () => {
    await db.query(`
      INSERT INTO public.product_feedback (submitted_by, category, message)
      SELECT $1, 'bug', 'Feedback sample' FROM generate_series(1, 5)`, [authorId]);
    expect((await call('/api/feedback', 'POST', author, { category: 'bug', message: 'One more feedback submission.' })).status).toBe(429);
    expect((await call('/api/feedback', 'DELETE', author, undefined, false)).status).toBe(403);
    expect(await (await call('/api/feedback', 'DELETE', collegeOwner)).json()).toEqual({ deleted: 0 });
    expect(await (await call('/api/feedback', 'DELETE', author)).json()).toEqual({ deleted: 5 });
    expect(await (await call('/api/super-admin/feedback?status=all', 'GET', owner)).json()).toMatchObject({ total: 0 });
    const receipts = await db.query('SELECT message, rating, withdrawn_at FROM public.product_feedback WHERE submitted_by = $1', [authorId]);
    expect(receipts.rows).toHaveLength(5);
    for (const row of receipts.rows) expect(row).toEqual({ message: null, rating: null, withdrawn_at: expect.any(Date) });
    expect((await call('/api/feedback', 'POST', author, { category: 'bug', message: 'Another feedback submission.' })).status).toBe(429);
  });
});
