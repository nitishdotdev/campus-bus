/* global document */
// Read-only production acceptance pass. It signs in with the dedicated SMOKE accounts through the real
// sign-in form, visits every dashboard route at three widths, and records what the browser sees.
// It never submits a form or starts a trip, and it signs every session out at the end.
// Usage (in CI): node scripts/prod-acceptance.mjs   (see .github/workflows/acceptance.yml)
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FRONTEND = process.env.FRONTEND_ORIGIN ?? 'https://mycampusbus.vercel.app';
const BACKEND = process.env.RENDER_ORIGIN ?? 'https://campus-bus-klef.onrender.com';
const RELEASE_SHA = process.env.RELEASE_SHA ?? '';
const OUT = process.env.ACCEPTANCE_OUT ?? 'acceptance-out';
const LIVE_OBSERVE_MS = Number(process.env.LIVE_OBSERVE_MS ?? 20000);

const accounts = {
  student: { email: process.env.SMOKE_STUDENT_EMAIL, password: process.env.SMOKE_STUDENT_PASSWORD },
  driver: { email: process.env.SMOKE_DRIVER_EMAIL, password: process.env.SMOKE_DRIVER_PASSWORD },
  admin: { email: process.env.SMOKE_EMAIL, password: process.env.SMOKE_PASSWORD }
};

const routes = {
  student: ['/student', '/student/buses', '/student/chat', '/student/routes', '/student/schedules', '/student/announcements', '/student/settings'],
  driver: ['/driver', '/driver/trips', '/driver/bus', '/driver/live-location', '/driver/announcements', '/driver/history', '/driver/settings'],
  admin: ['/admin', '/admin/buses', '/admin/routes', '/admin/drivers', '/admin/trips', '/admin/assignments', '/admin/announcements', '/admin/users', '/admin/students', '/admin/reports']
};

const viewports = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 834, height: 1112 },
  mobile: { width: 390, height: 844 }
};

const checks = [];
const pages = [];
const record = (id, status, detail) => {
  checks.push({ id, status, detail });
  console.log(`${status.padEnd(7)} ${id} ${detail ? '- ' + detail : ''}`);
};

mkdirSync(OUT, { recursive: true });

// ---------- 1. Revisions, readiness and health (plain HTTP from the runner) ----------
async function getText(url, init = {}) {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(60_000), ...init });
  return { status: response.status, headers: response.headers, body: await response.text() };
}

async function verifyRevisions() {
  const html = await getText(`${FRONTEND}/`);
  const meta = html.body.match(/<meta[^>]*campusbus-revision[^>]*>/)?.[0] ?? '';
  const frontendRevision = meta.match(/content="([^"]+)"/)?.[1] ?? '';
  record('frontend.revision', frontendRevision === RELEASE_SHA ? 'PASS' : 'FAIL',
    `served ${frontendRevision || 'none'}, expected ${RELEASE_SHA}`);

  // /api/health can answer 503 BACKEND_UNAVAILABLE while the free Render instance wakes. Record the first
  // answer, then retry a bounded number of times so a cold start is visible instead of hidden.
  const health = [];
  for (let attempt = 1; attempt <= 4; attempt++) {
    const r = await getText(`${FRONTEND}/api/health`);
    health.push(r.status);
    if (r.status === 200) break;
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }
  const healthOk = health.at(-1) === 200;
  record('frontend.proxy/api/health', health[0] === 200 ? 'PASS' : healthOk ? 'FAIL' : 'FAIL',
    `attempts ${health.join(' -> ')}${healthOk && health[0] !== 200 ? ' (cold start: recovered after retry)' : ''}`);
  for (const path of ['/api/ready', '/api/config']) {
    const r = await getText(`${FRONTEND}${path}`);
    record(`frontend.proxy${path}`, r.status === 200 ? 'PASS' : 'FAIL', `HTTP ${r.status} ${r.body.slice(0, 120)}`);
  }

  const ready = await getText(`${BACKEND}/api/ready`);
  const backendRevision = ready.headers.get('x-campusbus-revision') ?? '';
  record('backend.revision', ready.status === 200 && backendRevision === RELEASE_SHA ? 'PASS' : 'FAIL',
    `HTTP ${ready.status}, revision ${backendRevision || 'none'}, expected ${RELEASE_SHA}`);

  const anon = await getText(`${FRONTEND}/api/auth/me`);
  record('auth.anonymous-me', anon.status === 401 ? 'PASS' : 'FAIL', `HTTP ${anon.status}`);

  const config = await getText(`${FRONTEND}/api/config`);
  let timezone = '';
  try { timezone = JSON.parse(config.body).timeZone; } catch { /* checked below */ }
  record('api.config.timezone', timezone === 'Asia/Kolkata' ? 'PASS' : 'FAIL', `timeZone ${timezone || 'missing'}`);
}

// ---------- 2. Browser checks ----------
const SAFE_TEXT = /something went wrong|unexpected error|failed to load|internal server error/i;

async function visit(context, role, viewportName, route) {
  const page = context.pages()[0] ?? (await context.newPage());
  await page.setViewportSize(viewports[viewportName]);
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const apiFailures = [];
  const onConsole = (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 240)); };
  const onPageError = (err) => pageErrors.push(String(err.message ?? err).slice(0, 240));
  const onFailed = (req) => failedRequests.push(`${req.method()} ${req.url().slice(0, 160)} ${req.failure()?.errorText ?? ''}`.trim());
  const onResponse = (res) => {
    const url = res.url();
    if (url.includes('/api/') && res.status() >= 400 && !(url.endsWith('/api/auth/me') && res.status() === 401)) {
      apiFailures.push(`${res.status()} ${url.slice(0, 160)}`);
    }
  };
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('requestfailed', onFailed);
  page.on('response', onResponse);

  const response = await page.goto(`${FRONTEND}${route}`, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch((e) => ({ status: () => `NAV_ERROR ${e.message.slice(0, 120)}` }));
  // Readiness, not a fixed delay: wait until every loading line has gone or an alert has appeared. A page that is
  // still loading when the budget ends is reported as stillLoading, so a real stall is not hidden by a sleep.
  await page
    .waitForFunction(
      () => !document.querySelector('[role="status"].nb-loading-line') || document.querySelector('[role="alert"]'),
      undefined,
      { timeout: 30_000 }
    )
    .catch(() => {});

  const info = await page.evaluate((errorPattern) => {
    const h1 = document.querySelector('h1')?.textContent?.trim() ?? '';
    const text = document.body?.innerText ?? '';
    const errorCopy = new RegExp(errorPattern, 'i').test(text);
    const alerts = [...document.querySelectorAll('[role="alert"]')].map((a) => a.textContent.trim()).filter(Boolean);
    const overflowX = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
    return { h1, textSample: text.slice(0, 200), alerts, overflowX, errorCopy, stillLoading: Boolean(document.querySelector('[role="status"].nb-loading-line')) };
  }, SAFE_TEXT.source);

  const name = `${role}-${viewportName}-${route.replace(/\//g, '_') || 'root'}`;
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true }).catch(() => {});

  page.off('console', onConsole);
  page.off('pageerror', onPageError);
  page.off('requestfailed', onFailed);
  page.off('response', onResponse);

  const result = {
    role, viewport: viewportName, route,
    httpStatus: typeof response.status === 'function' ? response.status() : null,
    finalPath: new URL(page.url()).pathname,
    h1: info.h1,
    alerts: info.alerts,
    overflowX: info.overflowX,
    stillLoading: info.stillLoading,
    errorCopy: info.errorCopy,
    consoleErrors, pageErrors, failedRequests, apiFailures,
    screenshot: `${name}.png`
  };
  pages.push(result);
  return result;
}

async function signIn(browser, role) {
  const context = await browser.newContext({ viewport: viewports.desktop, locale: 'en-IN', timezoneId: 'Asia/Kolkata' });
  const page = await context.newPage();
  await page.goto(`${FRONTEND}/signin?role=${role}`, { waitUntil: 'domcontentloaded' });
  await page.fill('#email', accounts[role].email);
  await page.fill('#password', accounts[role].password);
  const loginResponse = page.waitForResponse((r) => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST', { timeout: 30_000 }).catch(() => null);
  await page.click('button[type="submit"]');
  const login = await loginResponse;
  let csrfToken = '';
  if (login && login.ok()) {
    csrfToken = (await login.json().catch(() => ({})))?.csrfToken ?? '';
  }
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 30_000 }).catch(() => {});
  const landed = new URL(page.url()).pathname;
  const ok = landed.startsWith(`/${role}`);
  record(`auth.${role}.sign-in`, ok ? 'PASS' : 'FAIL', `landed on ${landed}`);
  return { context, page, csrfToken, ok };
}

async function signOut(session) {
  if (!session.csrfToken) return record(`auth.${session.role}.sign-out`, 'NOT TESTED', 'no CSRF token captured');
  const response = await session.context.request.post(`${FRONTEND}/api/auth/logout`, {
    headers: { origin: FRONTEND, 'x-csrf-token': session.csrfToken }
  });
  record(`auth.${session.role}.sign-out`, response.ok() ? 'PASS' : 'FAIL', `HTTP ${response.status()}`);
  await session.context.close();
}

// Passive observation: count live socket frames on the student dashboard without generating any data.
async function observeLiveSocket(session) {
  const frames = { sockets: [], received: 0 };
  session.page.on('websocket', (ws) => {
    frames.sockets.push(ws.url().slice(0, 120));
    ws.on('framereceived', () => { frames.received += 1; });
  });
  await session.page.goto(`${FRONTEND}/student`, { waitUntil: 'domcontentloaded' });
  await session.page.waitForTimeout(LIVE_OBSERVE_MS);
  const buses = await session.context.request.get(`${FRONTEND}/api/buses`, { headers: { origin: FRONTEND } });
  let busCount = null;
  let withFix = null;
  try {
    const body = await buses.json();
    const list = Array.isArray(body) ? body : body.buses ?? body.items ?? [];
    busCount = list.length;
    withFix = list.filter((b) => b.position && typeof b.position.lat === 'number').length;
  } catch { /* reported below */ }
  record('realtime.student.socket-connected', frames.sockets.length > 0 ? 'PASS' : 'FAIL',
    `sockets: ${frames.sockets.join(', ') || 'none'}`);
  record('realtime.student.passive-frames', 'NOT TESTED',
    `${frames.received} frames received in ${LIVE_OBSERVE_MS / 1000}s; buses in snapshot ${busCount ?? 'unknown'}, with a position ${withFix ?? 'unknown'}. No live movement was generated, so this is not a sync test.`);
}

async function main() {
  const summary = { releaseSha: RELEASE_SHA, startedAt: new Date().toISOString() };
  await verifyRevisions();

  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  try {
    for (const role of Object.keys(routes)) {
      const session = await signIn(browser, role);
      session.role = role;
      if (session.ok) {
        for (const viewportName of Object.keys(viewports)) {
          for (const route of routes[role]) {
            await visit(session.context, role, viewportName, route);
          }
        }
        if (role === 'student') await observeLiveSocket(session);
      }
      await signOut(session);
    }
  } finally {
    await browser.close();
  }

  const summaryPath = join(OUT, 'report.json');
  writeFileSync(summaryPath, JSON.stringify({ ...summary, finishedAt: new Date().toISOString(), checks, pages }, null, 2));
  const failedChecks = checks.filter((c) => c.status === 'FAIL').length;
  const pageIssues = pages.filter((p) => p.httpStatus !== 200 || p.pageErrors.length || p.apiFailures.length || p.failedRequests.length || p.consoleErrors.length || p.stillLoading || p.errorCopy || p.alerts.length || p.overflowX).length;
  const flagged = pages.filter((p) => p.httpStatus !== 200 || p.pageErrors.length || p.apiFailures.length || p.failedRequests.length || p.consoleErrors.length || p.stillLoading || p.errorCopy || p.alerts.length || p.overflowX);
  for (const p of flagged) {
    console.log(`ISSUE ${p.role} ${p.viewport} ${p.route} http=${p.httpStatus} final=${p.finalPath} h1="${p.h1}" overflowX=${p.overflowX} stillLoading=${p.stillLoading} errorCopy=${p.errorCopy} alerts=${JSON.stringify(p.alerts)} pageErrors=${JSON.stringify(p.pageErrors)} apiFailures=${JSON.stringify(p.apiFailures)} failedRequests=${JSON.stringify(p.failedRequests)} consoleErrors=${JSON.stringify(p.consoleErrors)}`);
  }
  console.log(`\nchecks: ${checks.length} (FAIL ${failedChecks}); pages visited: ${pages.length}; pages with issues: ${pageIssues}`);
  if (failedChecks > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error('acceptance run crashed:', error);
  process.exitCode = 1;
});
