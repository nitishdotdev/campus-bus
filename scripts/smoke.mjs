#!/usr/bin/env node
// Production smoke test. Read-only except for one sign-in when SMOKE_EMAIL and SMOKE_PASSWORD are set.
// Usage: BASE_URL=https://campus-bus.example.org node scripts/smoke.mjs
// Exits non-zero on the first failed check, and prints each check's result.
const base = (process.env.BASE_URL ?? '').replace(/\/$/, '');
if (!base) {
  console.error('Set BASE_URL, for example https://campus-bus.onrender.com');
  process.exit(2);
}
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

async function get(path, init = {}) {
  return fetch(base + path, { redirect: 'manual', ...init });
}

const health = await get('/api/health');
check('health returns ok', health.status === 200 && (await health.json()).status === 'ok', `HTTP ${health.status}`);

const ready = await get('/api/ready');
check('readiness returns ready (migrations applied, database reachable)', ready.status === 200, `HTTP ${ready.status}`);

const unknownApi = await get('/api/this-does-not-exist');
const unknownBody = unknownApi.headers.get('content-type')?.includes('application/json') ? await unknownApi.json() : null;
check('unknown API path is JSON 404, never the app shell', unknownApi.status === 404 && unknownBody?.error?.code === 'NOT_FOUND', `HTTP ${unknownApi.status}`);

const spa = await get('/student/routes/1');
const spaHtml = (await spa.text()).includes('<div id="root"');
check('client routes serve the single-page app shell', spa.status === 200 && spaHtml, `HTTP ${spa.status}`);

const socket = await get('/socket.io/?EIO=4&transport=polling');
const socketText = await socket.text();
check('Socket.IO polling handshake answers from the same origin', socket.status === 200 && socketText.includes('"sid"'), `HTTP ${socket.status}`);

const headers = await get('/student');
const csp = headers.headers.get('content-security-policy') ?? '';
check('Content-Security-Policy is set', csp.includes("default-src 'self'"));
check('X-Frame-Options is DENY', headers.headers.get('x-frame-options') === 'DENY');
check('X-Content-Type-Options is nosniff', headers.headers.get('x-content-type-options') === 'nosniff');

const config = await get('/api/config');
const configBody = await config.json();
check('GPS simulation is disabled on this origin', configBody.simulatedGpsAllowed === false);

// Demo accounts must not exist on a production database. A demo sign-in must fail.
const demo = await fetch(`${base}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: base },
  body: JSON.stringify({ email: 'student@campusbus.test', password: 'demo-password-change-me' })
});
check('no demo account can sign in (demo sign-in is refused)', demo.status === 401, `HTTP ${demo.status}`);

const email = process.env.SMOKE_EMAIL;
const password = process.env.SMOKE_PASSWORD;
if (email && password) {
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ email, password }),
    redirect: 'manual'
  });
  const setCookie = login.headers.get('set-cookie') ?? '';
  check('sign-in succeeds for the smoke account', login.status === 200, `HTTP ${login.status}`);
  check('session cookie is HttpOnly', /httponly/i.test(setCookie));
  check('session cookie is SameSite=Strict', /samesite=strict/i.test(setCookie));
  check('session cookie is Secure', /;\s*secure/i.test(setCookie));
  if (login.status === 200) {
    const cookie = setCookie.split(';')[0];
    const me = await get('/api/auth/me', { headers: { cookie } });
    check('signed-in session reads the account', me.status === 200, `HTTP ${me.status}`);
  }
} else {
  console.log('SKIP  sign-in checks (set SMOKE_EMAIL and SMOKE_PASSWORD to run them)');
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} of ${results.length} checks passed.`);
process.exit(failed === 0 ? 0 : 1);
