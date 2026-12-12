#!/usr/bin/env node
// BASE_URL is the frontend origin. SOCKET_URL is the Render origin for a split deployment.
import { io } from 'socket.io-client';
import { isUnpublishedSourceMap } from './source-map-policy.mjs';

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
const missingPage = await request('/campusbus-missing-page-smoke');
const notFoundHtml = missingPage.status === 404 && missingPage.headers.get('content-type')?.includes('text/html')
  ? await missingPage.text() : '';
const hasBrandedNotFound = notFoundHtml.includes('<h1>Page not found</h1>');
check('unrecognized public routes return the custom HTTP 404', hasBrandedNotFound);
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
  check('production source map is not published', await isUnpublishedSourceMap(map, hasBrandedNotFound ? notFoundHtml : null));
} else {
  check('production asset found', false);
}
check('direct WebSocket rejects anonymous connections', await socketAttempt() === 'UNAUTHENTICATED');

const roleChecks = [
  { role: 'admin', env: 'SMOKE', allowed: '/api/admin/fleet', denied: '/api/driver/assignment' },
  { role: 'student', env: 'SMOKE_STUDENT', allowed: '/api/routes', denied: '/api/admin/fleet' },
  { role: 'driver', env: 'SMOKE_DRIVER', allowed: '/api/driver/assignment', denied: '/api/admin/fleet' }
];

async function checkAccount({ role, env, allowed, denied }) {
  const email = process.env[env + '_EMAIL'];
  const password = process.env[env + '_PASSWORD'];
  if (!email || !password) {
    if (process.env.REQUIRE_ALL_SMOKE_ROLES === 'true' || (role === 'admin' && process.env.REQUIRE_SMOKE_ACCOUNT === 'true')) {
      check(role + ' smoke credentials are configured (' + env + '_EMAIL and ' + env + '_PASSWORD)', false);
    } else {
      console.log('SKIP  ' + role + ' authenticated checks (designated account required)');
    }
    return;
  }
  const verify = (name, ok) => check(role + ': ' + name, ok);
  const login = await request('/api/auth/login', {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, role })
  });
  verify('sign-in through the role-specific portal', login.ok);
  if (!login.ok) {
    const code = (await login.json().catch(() => null))?.error?.code;
    const knownCodes = ['INVALID_CREDENTIALS', 'ACCOUNT_DISABLED', 'RATE_LIMITED', 'VALIDATION_FAILED'];
    console.log(role + ' sign-in returned HTTP ' + login.status + (knownCodes.includes(code) ? ' ' + code : ''));
    return;
  }

  const sessionAtLogin = await login.json();
  const cookieHeader = login.headers.get('set-cookie') ?? '';
  verify('session cookie is Secure, HttpOnly, Strict and host-only', /^cb_session=[^;]+;/.test(cookieHeader) &&
    /;\s*secure\b/i.test(cookieHeader) && /;\s*httponly\b/i.test(cookieHeader) && /;\s*samesite=strict\b/i.test(cookieHeader) &&
    /;\s*path=\//i.test(cookieHeader) && !/;\s*domain=/i.test(cookieHeader));
  const cookie = cookieHeader.split(';')[0];
  const headers = { origin: base, cookie, 'x-csrf-token': sessionAtLogin.csrfToken };
  try {
    const me = await request('/api/auth/me', { headers: { cookie } });
    const session = await me.json().catch(() => null);
    verify('session persists and returns the intended role', me.ok && session?.user?.role === role && session.user?.id === sessionAtLogin.user?.id);
    verify('role-authorized endpoint is available', (await request(allowed, { headers: { cookie } })).ok);
    const campus = await request('/api/campus', { headers: { cookie } });
    verify('college settings are available', campus.ok && typeof (await campus.json().catch(() => null))?.campus?.name === 'string');
    if (role === 'student') {
      for (const [path, key] of [
        ['/api/buses', 'buses'], ['/api/saved-routes', 'routeIds'], ['/api/scheduled-trips', 'trips'],
        ['/api/chat', 'rooms'], ['/api/service-notices', 'notices'], ['/api/notifications', 'items']
      ]) {
        const result = await request(path, { headers: { cookie } });
        verify(path + ' returns a college-scoped snapshot', result.ok && Array.isArray((await result.json().catch(() => null))?.[key]));
      }
    }

    verify('other privileged API stays protected', await apiError(await request(denied, { headers: { cookie } }), 403, 'FORBIDDEN'));
    const noCsrf = await request('/api/auth/socket-ticket', { method: 'POST', headers: { origin: base, cookie } });
    verify('issuing a ticket requires CSRF', await apiError(noCsrf, 403, 'CSRF_FAILED'));
    const wrongCsrf = await request('/api/auth/socket-ticket', {
      method: 'POST', headers: { origin: base, cookie, 'x-csrf-token': 'invalid-smoke-token' }
    });
    verify('incorrect CSRF token is rejected', await apiError(wrongCsrf, 403, 'CSRF_FAILED'));
    const issue = async () => {
      const response = await request('/api/auth/socket-ticket', { method: 'POST', headers });
      return response.status === 201 ? (await response.json()).ticket : undefined;
    };
    const ticket = await issue();
    verify('direct WebSocket accepts a ticket without a cookie', Boolean(ticket) && await socketAttempt(ticket) === 'connected');
    verify('direct WebSocket refuses to reuse a ticket', Boolean(ticket) && await socketAttempt(ticket) === 'UNAUTHENTICATED');
    const next = await issue();
    verify('a fresh ticket reconnects', Boolean(next) && await socketAttempt(next) === 'connected');
  } finally {
    const logout = await request('/api/auth/logout', { method: 'POST', headers });
    verify('logout revokes the session', logout.status === 204 &&
      await apiError(await request('/api/auth/me', { headers: { cookie } }), 401, 'UNAUTHENTICATED'));
  }
}

for (const role of roleChecks) {
  try {
    await checkAccount(role);
  } catch {
    check(role.role + ': authenticated smoke completed without a transport or response error', false);
  }
}
console.log(`\n${count - failures} of ${count} checks passed.`);
process.exitCode = failures ? 1 : 0;
