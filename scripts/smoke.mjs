#!/usr/bin/env node
// BASE_URL is the frontend origin. SOCKET_URL is the Render origin for a split deployment.
import { io } from 'socket.io-client';

const base = process.env.BASE_URL?.replace(/\/$/, '');
const realtime = (process.env.SOCKET_URL || base)?.replace(/\/$/, '');
if (!base || !realtime) {
  console.error('Set BASE_URL to the frontend and SOCKET_URL to the backend for a split deployment.');
  process.exit(2);
}
let count = 0;
let failures = 0;
function check(name, ok) {
  count++;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
}

function request(path, options = {}) {
  return fetch(base + path, { redirect: 'manual', signal: AbortSignal.timeout(30_000), ...options });
}

async function apiError(response, status, code) {
  return response.status === status && response.headers.get('content-type')?.includes('application/json') &&
    (await response.json()).error?.code === code;
}

function socketAttempt(ticket) {
  return new Promise((resolve) => {
    const socket = io(realtime, {
      reconnection: false, timeout: 10_000, transports: ['websocket'],
      extraHeaders: { origin: base }, auth: { ticket }
    });
    const finish = (result) => {
      socket.close();
      resolve(result);
    };
    socket.once('connect', () => finish('connected'));
    socket.once('connect_error', (err) => finish(err.message));
  });
}

const health = await request('/api/health');
check('proxied health returns ok', health.ok && (await health.json()).status === 'ok');
const ready = await request('/api/ready');
check('proxied readiness confirms the current schema', ready.ok && (await ready.json()).status === 'ready');
const unknown = await request('/api/this-does-not-exist');
check('unknown API paths return API JSON', await apiError(unknown, 404, 'NOT_FOUND'));
const anonymous = await request('/api/auth/me');
check('anonymous session probe returns 401 JSON', await apiError(anonymous, 401, 'UNAUTHENTICATED'));
const invalidLogin = await request('/api/auth/login', {
  method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: '{}'
});
check('login POST reaches the API handler', await apiError(invalidLogin, 400, 'VALIDATION_FAILED'));
const foreign = await request('/api/config', { headers: { origin: 'https://unrelated.example' } });
check('unlisted origins are rejected', foreign.status === 403);
const spa = await request('/student/routes/1');
const html = await spa.text();
check('nested client paths serve the SPA', spa.ok && html.includes('<div id="root"'));
if (process.env.RELEASE_SHA) {
  const home = await request('/', { headers: { 'cache-control': 'no-cache' } });
  const revision = (await home.text()).match(/<meta name="campusbus-revision" content="([a-f0-9]{40})"/i)?.[1];
  check('production alias serves the expected frontend revision', home.ok && revision === process.env.RELEASE_SHA);
}
const csp = spa.headers.get('content-security-policy') ??
  html.match(/<meta[^>]+http-equiv="Content-Security-Policy"[^>]+content="([^"]+)"/i)?.[1]
    ?.replace(/&#(?:39|x27);|&apos;/gi, "'") ?? '';
check('CSP is present', csp.includes("default-src 'self'"));
check('clickjacking protection is present', spa.headers.get('x-frame-options') === 'DENY');
check('MIME sniffing protection is present', spa.headers.get('x-content-type-options') === 'nosniff');
const config = await request('/api/config');
check('production simulation is disabled', config.ok && (await config.json()).simulatedGpsAllowed === false);
const asset = html.match(/<script[^>]+src="(\/assets\/[^"]+\.js)"/)?.[1];
if (asset) {
  const js = await request(asset);
  check('production source-map references are absent', js.ok && !/\/\/[#@]\s*sourceMappingURL=/.test(await js.text()));
  const map = await request(asset + '.map');
  check('production source map is not published', map.status === 404);
} else {
  check('production asset found', false);
}
check('direct WebSocket rejects anonymous connections', await socketAttempt() === 'UNAUTHENTICATED');

const email = process.env.SMOKE_EMAIL;
const password = process.env.SMOKE_PASSWORD;
if (email && password) {
  const login = await request('/api/auth/login', {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, role: 'admin' })
  });
  if (!login.ok) {
    const response = await login.json().catch(() => null);
    const code = response?.error?.code;
    const known = ['INVALID_CREDENTIALS', 'ACCOUNT_DISABLED', 'RATE_LIMITED', 'VALIDATION_FAILED'];
    console.log(`Admin sign-in returned HTTP ${login.status}${known.includes(code) ? ` ${code}` : ''}.`);
  }
  const cookieHeader = login.headers.get('set-cookie') ?? '';
  check('administrator signs in through the frontend', login.ok);
  if (login.ok) {
    check('session cookie is Secure, HttpOnly, Strict and host-only', /;\s*secure/i.test(cookieHeader) &&
      /httponly/i.test(cookieHeader) && /samesite=strict/i.test(cookieHeader) && !/;\s*domain=/i.test(cookieHeader));
    const cookie = cookieHeader.split(';')[0];
    const me = await request('/api/auth/me', { headers: { cookie } });
    check('proxied session survives a fresh request', me.ok);
    const session = await me.json();
    check('signed-in account has the admin role', session.user?.role === 'admin');
    const headers = { origin: base, cookie, 'x-csrf-token': session.csrfToken };
    const noCsrf = await request('/api/auth/socket-ticket', { method: 'POST', headers: { origin: base, cookie } });
    check('issuing a ticket requires CSRF', await apiError(noCsrf, 403, 'CSRF_FAILED'));
    async function issue() {
      const response = await request('/api/auth/socket-ticket', { method: 'POST', headers });
      return response.status === 201 ? (await response.json()).ticket : undefined;
    }
    const ticket = await issue();
    check('direct WebSocket accepts a ticket without a cookie', Boolean(ticket) && await socketAttempt(ticket) === 'connected');
    check('direct WebSocket refuses to reuse a ticket', Boolean(ticket) && await socketAttempt(ticket) === 'UNAUTHENTICATED');
    const next = await issue();
    check('a fresh ticket reconnects', Boolean(next) && await socketAttempt(next) === 'connected');
    const logout = await request('/api/auth/logout', { method: 'POST', headers });
    check('proxied logout invalidates the session', logout.status === 204 &&
      (await request('/api/auth/me', { headers: { cookie } })).status === 401);
  }
} else {
  const required = process.env.REQUIRE_SMOKE_ACCOUNT === 'true';
  if (required) check('designated smoke account is configured (SMOKE_EMAIL and SMOKE_PASSWORD)', false);
  else console.log('SKIP  signed-in, ticket and logout checks (requires a designated smoke account)');
}
console.log(`\n${count - failures} of ${count} checks passed.`);
process.exitCode = failures ? 1 : 0;
