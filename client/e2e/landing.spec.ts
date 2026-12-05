import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const widths = [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920];

for (const width of widths) {
  test(`landing fits ${width}px without horizontal overflow`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Never miss your campus bus again.');
    await expect(page.getByRole('link', { name: 'Track Buses' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Built for 3 roles' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('desktop links reach the expected content and real account flows', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('CampusBus — Real-Time Campus Bus Tracking');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });

  for (const [label, fragment] of [['Features', 'features'], ['Roles', 'roles'], ['Tracking', 'tracking'], ['FAQ', 'faq']]) {
    await nav.getByRole('link', { name: label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`#${fragment}$`));
    await expect(page.locator(`#${fragment}`)).toBeFocused();
  }

  await page.getByText('Who can sign up?', { exact: true }).click();
  await expect(page.getByText(/Students can create an account/)).toBeVisible();

  for (const [label, path] of [['Login', '/choose-role'], ['Get Started', '/choose-role?intent=signup']]) {
    await nav.getByRole('link', { name: label, exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname + url.search === path);
    await page.goto('/');
  }
  await page.getByRole('link', { name: 'Get Started with CampusBus' }).click();
  await expect(page).toHaveURL(/\/choose-role\?intent=signup$/);
  await page.goto('/');
  await page.getByRole('link', { name: 'Track Buses' }).click();
  await expect(page).toHaveURL(/\/signin\?role=student$/);
});

test('the demo is interactive and does not request fleet data or geolocation', async ({ page, baseURL }) => {
  const unexpected: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if ((path.startsWith('/api/') && path !== '/api/auth/me') || path.startsWith('/socket.io/')) unexpected.push(path);
  });
  page.on('websocket', (socket) => {
    const url = new URL(socket.url());
    // The Vite test server opens a development-only hot reload connection.
    const isVite = baseURL && url.host === new URL(baseURL).host && url.pathname === '/' && url.searchParams.has('token');
    if (!isVite) unexpected.push(url.pathname);
  });
  page.on('pageerror', (error) => unexpected.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const isAnonymousSession = message.location().url.endsWith('/api/auth/me') && message.text().includes('401');
    if (!isAnonymousSession) unexpected.push(message.text());
  });
  await page.addInitScript(() => {
    for (const name of ['getCurrentPosition', 'watchPosition']) {
      Object.defineProperty(navigator.geolocation, name, { value: () => { throw new Error('The public demo requested geolocation'); } });
    }
  });
  await page.goto('/');
  await page.getByRole('link', { name: 'View Demo' }).click();
  await expect(page).toHaveURL(/#tracking$/);
  const demo = page.getByRole('region', { name: /Live Bus Tracking Demo/ });
  await expect(demo.getByText('Library')).toBeVisible();
  const zoomIn = demo.getByRole('button', { name: 'Zoom in' });
  await zoomIn.click();
  await expect(zoomIn).toBeDisabled();
  await expect(demo.locator('.lp-map-art')).toHaveAttribute('viewBox', '65 12 260 205');
  await demo.getByRole('button', { name: 'Zoom out' }).click();
  await expect(zoomIn).toBeEnabled();
  await demo.getByRole('button', { name: 'Advance demo bus' }).click();
  await expect(demo.getByText('Main Gate')).toBeVisible();
  await expect(demo.getByText('2 min')).toBeVisible();
  expect(unexpected).toEqual([]);
});

test('mobile menu, keyboard navigation, FAQ and reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
  const menu = page.getByRole('button', { name: 'Menu' });
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Features' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await menu.click();
  await page.getByRole('link', { name: 'FAQ' }).click();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeHidden();
  const disclosure = page.getByText('Does the demo show real buses?', { exact: true });
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/The demo uses a fictional bus/)).toBeVisible();
  await expect(page.locator('.lp-map-art')).toHaveCSS('animation-name', 'none');
});

test('landing has no WCAG 2.2 AA axe violations on desktop or mobile', async ({ page }) => {
  await page.goto('/');
  const audit = () => new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect((await audit()).violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }))).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Menu' }).click();
  expect((await audit()).violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }))).toEqual([]);
});

test('landing remains usable when fonts and images are unavailable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/*', (route) => {
    const type = route.request().resourceType();
    return type === 'font' || type === 'image' ? route.abort() : route.continue();
  });
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('.lp-map-art')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('link', { name: 'Track Buses' }).click();
  await expect(page).toHaveURL(/\/signin\?role=student$/);
});

test('signed-in visitors land on the appropriate protected dashboard', async ({ page }) => {
  await page.goto('/signin?role=student');
  await page.getByLabel('Email').fill('student@campusbus.test');
  await page.getByLabel('Password').fill('demo-password-change-me');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/student$/);
  for (const path of ['/', '/driver', '/admin']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/student$/);
  }
});
