import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { migrate } from '../src/cli/migrate.js';
import { hashPassword } from '../src/lib/passwords.js';
import { attachRealtime, type LiveHub } from '../src/realtime/hub.js';

const url = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_test';
const local = new URL(url);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(local.hostname) || local.pathname !== '/campusbus_test') {
  throw Error('Password recovery tests require the isolated loopback campusbus_test database.');
}
const origin = 'http://localhost:5173';
const provider = 'https://api.resend.com/emails';
const originalPassword = 'Old-password-4466';
const newPassword = 'New-long-password-5577';
const db = createPool({ databaseUrl: url, databaseSsl: false });
const mail: { to: string[]; subject: string; text: string }[] = [];
let server: Server;
let hub: LiveHub | undefined;
let base: string;
let hash: string;
const prefix = randomBytes(6).toString('hex');

async function user(label: string, role: string, status = 'active') {
  const email = `${prefix}-${label}@recovery.test`;
  await db.query(
    'INSERT INTO users (email, full_name, role, password_hash, status, college_id) SELECT $1, $2, $3, $4, $5, id FROM colleges WHERE slug = $6',
    [email, 'Recovery test account', role, hash, status, 'existing-campus']);
  return email;
}

async function post(path: string, body: unknown, cookie?: string) {
  return fetch(base + '/api/auth/' + path, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body)
  });
}
const request = (email: string, role: string) => post('password-recovery/start', { email, role });
const verify = (email: string, role: string, code: string) => post('password-recovery/verify', { email, role, code });
const reset = (role: string, cookie: string) => post('password-recovery/reset', { role, newPassword }, cookie);
async function messages(email: string, n: number) {
  await vi.waitFor(() => expect(mail.filter((m) => m.to.includes(email))).toHaveLength(n));
  return mail.filter((m) => m.to.includes(email));
}
async function codeFor(email: string, n = 1) {
  const m = await messages(email, n);
  return m.at(-1)!.text.match(/\b\d{6}\b/)![0];
}

beforeAll(async () => {
  await migrate(url, false, () => undefined);
  hash = await hashPassword(originalPassword);
  const liveFetch = globalThis.fetch;
  vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (input !== provider) return liveFetch(input, init);
    mail.push(JSON.parse(String(init?.body)));
    return Promise.resolve(new Response(null, { status: 200 }));
  });
  const config = loadConfig({
    NODE_ENV: 'test', DATABASE_URL: url, APP_ORIGINS: origin,
    ACCOUNT_MAIL_API_KEY: randomBytes(32).toString('hex'), ACCOUNT_MAIL_FROM: 'mail@recovery.test', ACCOUNT_MAIL_ORIGIN: origin
  });
  server = createServer((req,res) => app(req,res));
  hub = attachRealtime(server, { db, allowedOrigins: config.appOrigins, thresholds: config.thresholds });
  const app = createApp({ config, db, hub, limits: { apiPerMinuteIp: 300 } });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await hub?.close();
  if (server?.listening) await new Promise<void>((resolve, reject) => server.close((e) => e ? reject(e) : resolve()));
  await db.end();
});

describe('student and driver password recovery', () => {
  it.each(['student', 'driver'])('resets %s via a cookie; revokes sessions; confirms the password change', async (role) => {
    const email = await user(role, role);
    const signedIn = await post('login', { email, role, password: originalPassword });
    expect(signedIn.status).toBe(200);
    const oldCookie = signedIn.headers.get('set-cookie')!.split(';')[0]!;
    const start = await request(email, role);
    expect(start.status).toBe(202);
    expect(await start.json()).toEqual({ resendAfterSeconds: 60 });
    const code = await codeFor(email);
    const { rows } = await db.query('SELECT code_hash FROM password_recovery WHERE user_id = (SELECT id FROM users WHERE email = $1)', [email]);
    expect(rows[0].code_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(rows[0].code_hash).not.toBe(code);
    const authorization = await verify(email, role, code);
    expect(authorization.status).toBe(204);
    expect(await authorization.text()).toBe('');
    const header = authorization.headers.get('set-cookie')!;
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Strict');
    expect(header).toContain('Path=/api/auth/password-recovery');
    const tokenCookie = header.split(';')[0]!;
    expect((await verify(email, role, code)).status).toBe(400);
    expect((await reset(role === 'driver' ? 'student' : 'driver', tokenCookie)).status).toBe(400);
    const results = await Promise.all([reset(role, tokenCookie), reset(role, tokenCookie)]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 400]);
    expect((await messages(email, 2))[1]!.subject).toBe('Your CampusBus password was changed');
    expect((await fetch(base + '/api/auth/me', { headers: { origin, cookie: oldCookie } })).status).toBe(401);
    expect((await post('login', { email, role, password: originalPassword })).status).toBe(401);
    expect((await post('login', { email, role, password: newPassword })).status).toBe(200);
  });

  it('uses indistinguishable responses for unknown, disabled, wrong-role and ineligible admin identities', async () => {
    const email = await user('known', 'student');
    const admin = await user('admin', 'admin');
    const disabled = await user('disabled', 'driver', 'disabled');
    const ghost = `${prefix}-absent@recovery.test`;
    const attempts = [[email, 'student'], [email, 'driver'], [admin, 'student'], [disabled, 'driver'], [ghost, 'student']];
    for (const [address, role] of attempts) {
      const r = await request(address!, role!);
      expect(r.status).toBe(202);
      expect(await r.json()).toEqual({ resendAfterSeconds: 60 });
    }
    await messages(email, 1);
    expect(mail.filter((m) => m.to.includes(admin) || m.to.includes(disabled) || m.to.includes(ghost))).toHaveLength(0);
    expect((await request(admin, 'admin')).status).toBe(400);
  });

  it('enforces expiry, five misses, persisted cooldown, and invalidates a previous code on resend', async () => {
    const email = await user('limits', 'student');
    await request(email, 'student');
    const first = await codeFor(email);
    expect((await request(email, 'student')).status).toBe(202);
    expect(mail.filter((m) => m.to.includes(email))).toHaveLength(1);
    const wrong = first === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i++) expect((await verify(email, 'student', wrong)).status).toBe(400);
    expect((await verify(email, 'student', first)).status).toBe(400);
    const update = (set: string) => db.query(
      `UPDATE password_recovery SET ${set} WHERE user_id = (SELECT id FROM users WHERE email = $1)`, [email]);
    await update("last_issued_at = now() - interval '61 seconds'");
    await request(email, 'student');
    const second = await codeFor(email, 2);
    if (first !== second) expect((await verify(email, 'student', first)).status).toBe(400);
    await update("code_expires_at = now() - interval '1 second'");
    expect((await verify(email, 'student', second)).status).toBe(400);
    await update("last_issued_at = now() - interval '61 seconds', issued_count = 5");
    await request(email, 'student');
    expect(mail.filter((m) => m.to.includes(email))).toHaveLength(2);
  });

  it('checks reset deadline and account lifecycle after verified email ownership', async () => {
    const email = await user('lifecycle', 'driver');
    await request(email, 'driver');
    const token = (await verify(email, 'driver', await codeFor(email))).headers.get('set-cookie')!.split(';')[0]!;
    await db.query("UPDATE password_recovery SET reset_expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM users WHERE email = $1)", [email]);
    expect((await reset('driver', token)).status).toBe(400);
    await db.query("UPDATE password_recovery SET reset_expires_at = now() + interval '1 minute' WHERE user_id = (SELECT id FROM users WHERE email = $1)", [email]);
    await db.query("UPDATE users SET status = 'disabled' WHERE email = $1", [email]);
    expect((await reset('driver', token)).status).toBe(400);
  });

  it('limits the recovery start route by address', async () => {
    let status = 202;
    for (let i = 0; i < 21 && status !== 429; i++) status = (await request(`${prefix}-limit-${i}@recovery.test`, 'student')).status;
    expect(status).toBe(429);
  });
});
