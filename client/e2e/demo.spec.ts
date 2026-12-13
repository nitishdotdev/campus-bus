import AxeBuilder from '@axe-core/playwright';
import { expect, isOsmTileRequest, test, type Page } from './support/test';

const servicePath = (pathname: string) => /^\/(?:api|socket\.io)(?:\/|$)/.test(pathname);

function recordDemoTraffic(page: Page, baseURL: string) {
  const appOrigin = new URL(baseURL).origin;
  const calls: string[] = [];
  page.on('request', (request) => {
    const { origin, pathname } = new URL(request.url());
    if (servicePath(pathname) || (origin !== appOrigin && !isOsmTileRequest(request))) calls.push(`${request.method()} ${pathname}`);
  });
  page.on('websocket', (socket) => {
    const { pathname } = new URL(socket.url());
    if (servicePath(pathname)) calls.push(`WebSocket ${pathname}`);
  });
  return calls;
}

const controls = (page: Page) => page.getByRole('region', { name: 'Demo controls' });
const choose = (page: Page, role: 'student' | 'driver' | 'admin') =>
  page.locator(`main a[href="/demo/${role}"]`).click();

test('public demo opens all three isolated dashboards and links back to real sign-in', async ({ page, baseURL }) => {
  const calls = recordDemoTraffic(page, baseURL!);
  await page.goto('/demo');
  await expect(page.getByRole('heading', { name: 'Try CampusBus' })).toBeVisible();
  for (const role of ['student', 'driver', 'admin'] as const) {
    await choose(page, role);
    await expect(page).toHaveURL(new RegExp(`/demo/${role}/?$`));
    await expect(controls(page)).toContainText('Demo Mode — Simulated Data');
    await expect(page.locator('meta[name="robots"][content*="noindex"]')).not.toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeAttached();
    // Verify that normal role navigation stays inside demo, not the real dashboards.
    const target = { student: 'buses', driver: 'bus', admin: 'buses' }[role];
    const link = page.locator(`a[href="/demo/${role}/${target}"]`).filter({ visible: true }).first();
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/demo/${role}/${target}/?$`));
    if (role !== 'admin') await controls(page).getByRole('link', { name: 'Switch demo role' }).click();
  }

  expect(calls, 'Demo must not send HTTP API traffic or open production sockets').toEqual([]);
  const realProbe = page.waitForRequest((req) => new URL(req.url()).pathname === '/api/auth/me');
  await controls(page).getByRole('link', { name: 'Sign in or sign up' }).click();
  await expect(page).toHaveURL(/\/choose-role$/);
  await realProbe;
  await expect(controls(page)).toHaveCount(0);
});

test('simulated Driver trips survive role navigation but not reset or refresh', async ({ page, baseURL }) => {
  const calls = recordDemoTraffic(page, baseURL!);
  await page.addInitScript(() => {
    Object.defineProperty(navigator.geolocation, 'watchPosition', {
      value: () => { throw new Error('Demo may not access device GPS'); }
    });
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/demo/driver');
  const start = page.getByRole('button', { name: 'Start simulated trip' });
  const end = page.getByRole('button', { name: 'End Trip', exact: true });
  await expect(start).toBeEnabled();
  await start.click();
  await expect(end).toBeVisible();

  await controls(page).getByRole('link', { name: 'Switch demo role' }).click();
  await choose(page, 'student');
  await expect(controls(page)).toContainText('Simulated Data');
  await controls(page).getByRole('link', { name: 'Switch demo role' }).click();
  await choose(page, 'driver');
  await expect(end).toBeVisible();

  await controls(page).getByRole('button', { name: 'Reset demo' }).click();
  await expect(start).toBeEnabled();
  await start.click();
  await expect(end).toBeVisible();
  await page.reload();
  await expect(start).toBeEnabled();
  expect(calls).toEqual([]);
  expect(errors).toEqual([]);
});

test('demo selection and controls have no mobile overflow and remain keyboard accessible', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/demo');
  const isNotOverflowing = () => page.evaluate(() =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  await expect.poll(isNotOverflowing).toBe(true);
  const student = page.locator('main a[href="/demo/student"]');
  await student.focus();
  await expect(student).toBeFocused();
  await student.press('Enter');
  await expect(controls(page)).toBeVisible();
  await expect.poll(isNotOverflowing).toBe(true);
  const results = await new AxeBuilder({ page })
    .include('[aria-label="Demo controls"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(results.violations).toEqual([]);
});
