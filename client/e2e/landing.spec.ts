import { expect, test } from './support/test';
import { accessibilityScan } from './support/accessibility';

const widths = [320, 360, 375, 390, 425, 430, 768, 1024, 1280, 1440, 1920];

for (const width of widths) {
  test(`landing fits ${width}px without horizontal overflow`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Never miss your campus bus again.');
    await expect(page.getByRole('link', { name: 'Track My Bus' })).toBeVisible();
    const highlights = page.locator('.lp-hero-stickers');
    if (width < 768) await expect(highlights).toBeHidden();
    else await expect(highlights).toBeVisible();
    await expect(highlights.locator('li')).toHaveText(['Live GPS', 'Real-time', '3 roles']);
    await expect(page.getByRole('heading', { name: 'Built for 3 roles' })).toBeVisible();
    const demos = page.getByRole('region', { name: 'Just exploring? Try a demo.' });
    await expect(demos).toBeVisible();
    await expect(demos.getByText(/No signup required/)).toBeVisible();
    await expect(page.locator('.lp-demos + #faq')).toHaveCount(1);
    await expect(page.getByRole('link', { name: /Explore all CampusBus features|How CampusBus works for colleges/ })).toHaveCount(0);
    const cards = demos.getByRole('link');
    await expect(cards).toHaveCount(3);
    for (const [label, role] of [
      ['Student Demo Find your bus and check its ETA.', 'student'],
      ['Driver Demo Start a trip and follow the stops.', 'driver'],
      ['College Admin Demo Manage the fleet and assign drivers.', 'admin']
    ] as const) {
      await expect(demos.getByRole('link', { name: label, exact: true })).toHaveAttribute('href', `/demo/${role}`);
    }
    if (process.env.CAMPUSBUS_CAPTURE === '1' && [390, 768, 1440].includes(width)) {
      await demos.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `dashboard-evidence/landing-demos-${width}.jpg`, quality: 86, animations: 'disabled' });
    }
    const rects = await cards.evaluateAll(links => links.map(link => {
      const { top, right, bottom, left, height } = link.getBoundingClientRect();
      return { top, right, bottom, left, height };
    }));
    for (const [i, rect] of rects.entries()) {
      expect(rect.height).toBeGreaterThanOrEqual(44);
      if (!i) continue;
      if (width < 768) expect(rect.top).toBeGreaterThan(rects[i - 1]!.bottom);
      else {
        expect(rect.top).toBe(rects[0]!.top);
        expect(rect.left).toBeGreaterThan(rects[i - 1]!.right);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('demo cards give pointer and keyboard feedback without moving surrounding content', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  const cards = page.getByRole('region', { name: 'Just exploring? Try a demo.' }).getByRole('link');
  const student = cards.first();
  await student.scrollIntoViewIfNeeded();
  await page.evaluate(() => document.fonts.ready);
  const layout = () => cards.evaluateAll(links => links.map(link => {
    const card = link as HTMLElement;
    return [card.offsetTop, card.offsetLeft, card.offsetHeight, card.offsetWidth];
  }));
  const before = await layout();
  if (await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches)) {
    const offset = () => student.evaluate(el => {
      const transform = getComputedStyle(el).transform;
      return transform === 'none' ? 0 : new DOMMatrix(transform).m42;
    });
    await student.hover();
    await expect.poll(offset).toBe(-3);

    // The hover transform moves the hit box. Aim the actual press at the
    // settled card's left padding, not at a child text or SVG node.
    const hovered = await student.boundingBox();
    if (!hovered) throw new Error('Hovered demo card has no bounding box');
    const point = { x: hovered.x + 8, y: hovered.y + hovered.height / 2 };
    await page.mouse.move(point.x, point.y);
    await expect.poll(() => student.evaluate((el, { x, y }) =>
      document.elementFromPoint(x, y) === el, point)).toBe(true);

    await page.mouse.down();
    try {
      await expect.poll(offset).toBeGreaterThan(0);
    } finally {
      await page.mouse.move(0, 0);
      await page.mouse.up();
    }
    expect(await layout()).toEqual(before);
  }

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await student.hover();
  await expect(student).toHaveCSS('transform', 'none');
  await expect(student.locator('svg').last()).toHaveCSS('transform', 'none');
  await student.focus();
  await page.keyboard.press('Tab');
  await expect(cards.nth(1)).toBeFocused();
  await expect(cards.nth(1)).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/demo\/driver(?:\/|$)/);
});

test('the tracking demo starts in the top half of a typical phone viewport', async ({ page }) => {
  const height = 844;
  await page.setViewportSize({ width: 390, height });
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  const demo = page.getByRole('region', { name: /Live Bus Tracking Demo/ });
  await expect(demo).toBeVisible();
  expect((await demo.boundingBox())?.y).toBeLessThan(height / 2);
});

test('existing Features deep links still focus the landing section', async ({ page }) => {
  await page.goto('/#features');
  await expect(page.locator('#features')).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Features', exact: true })).toBeVisible();
});

test('desktop links reach the expected content and real account flows', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('CampusBus — Real-Time Campus Bus Tracking');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });

  await expect(nav.getByRole('link')).toHaveText(['Features', 'How It Works', 'About', 'Login/Signup']);
  await nav.getByRole('link', { name: 'How It Works' }).click();
  await expect(page).toHaveURL(/\/how-it-works$/);
  await expect(page.locator('main')).toBeFocused();
  await nav.getByRole('link', { name: 'Features' }).click();
  await expect(page).toHaveURL(/\/features$/);
  await expect(page.locator('main')).toBeFocused();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('CampusBus features');
  await expect(nav.getByRole('link', { name: 'Features' })).toHaveAttribute('aria-current', 'page');
  await page.goBack();
  await expect(page).toHaveTitle('How It Works | CampusBus');
  await page.goForward();
  await expect(page).toHaveURL(/\/features$/);

  await page.getByRole('banner').getByRole('link', { name: 'CampusBus', exact: true }).click();
  await expect(page.locator('#features')).toBeVisible();
  await page.getByRole('link', { name: 'About CampusBus' }).click();
  await expect(page).toHaveURL(/\/about$/);
  await nav.getByRole('link', { name: 'Login/Signup' }).click();
  await expect(page).toHaveURL(/\/choose-role$/);
  await expect(page.getByRole('link', { name: 'Create a student account' })).toHaveAttribute('href', '/signup');
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Get Started with CampusBus' })).toHaveAttribute('href', '/choose-role?intent=signup');
  await page.getByRole('link', { name: 'Track My Bus' }).click();
  await expect(page).toHaveURL(/\/signin\?role=student&intent=tracking$/);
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
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Features', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await menu.click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Features', exact: true }).click();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeHidden();
  await expect(page).toHaveURL(/\/features$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('CampusBus features');
  await page.goBack();
  await expect(page.locator('#faq')).toBeVisible();
  await expect(page.locator('#faq details[open]')).toHaveCount(0);
  const disclosure = page.getByText('What is CampusBus?', { exact: true });
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#faq details[open]')).toHaveCount(1);
  await expect(page.locator('#faq details[open]').getByText(/CampusBus is a multi-college bus tracking and transport management web app/)).toBeVisible();
  await page.keyboard.press('Space');
  await expect(page.locator('#faq details[open]')).toHaveCount(0);
  await expect(page.locator('.lp-map-art')).toHaveCSS('animation-name', 'none');
});

test('landing has no WCAG 2.2 AA axe violations on desktop or mobile', async ({ page }) => {
  await page.goto('/');
  const audit = () => accessibilityScan(page).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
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
  await page.getByRole('link', { name: 'Track My Bus' }).click();
  await expect(page).toHaveURL(/\/signin\?role=student&intent=tracking$/);
});

test('tracking sign-in preserves the live panel and the dashboard link', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Track My Bus' }).click();
  await expect(page.getByRole('link', { name: 'Create an account' })).toHaveAttribute('href', '/signup?intent=tracking');
  await page.getByLabel('Email').fill('student@campusbus.test');
  await page.getByLabel('Password').fill('demo-password-change-me');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/student#live-panel$/);
  await expect(page.getByRole('heading', { name: 'Live Bus Tracking' })).toBeVisible();
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav.getByRole('link', { name: 'Login/Signup' })).toHaveAttribute('href', '/student');
  await expect(page.getByRole('link', { name: 'Track My Bus' })).toHaveAttribute('href', '/student#live-panel');
  await expect(page.getByRole('link', { name: 'Get Started with CampusBus' })).toHaveAttribute('href', '/student');
  await expect(page.getByRole('link', { name: 'My Dashboard', exact: true })).toHaveCount(0);
  await nav.getByRole('link', { name: 'Login/Signup' }).click();
  await expect(page).toHaveURL(/\/student$/);

  for (const path of ['/driver', '/admin']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/student$/);
  }
});

for (const role of ['driver', 'admin']) {
  test(`public account links respect the ${role} role`, async ({ page }) => {
    await page.goto(`/signin?role=${role}`);
    await page.getByLabel('Email').fill(role === 'driver' ? 'driver1@campusbus.test' : 'admin@campusbus.test');
    await page.getByLabel('Password').fill('demo-password-change-me');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(new RegExp(`/${role}$`));
    await page.goto('/');
    const dashboard = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Login/Signup' });
    await expect(dashboard).toHaveAttribute('href', `/${role}`);
    await expect(page.getByRole('link', { name: 'Get Started with CampusBus' })).toHaveAttribute('href', `/${role}`);
    await expect(page.getByRole('link', { name: 'My Dashboard', exact: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Track My Bus' })).toHaveCount(0);
    await page.goto('/signin?role=student&intent=tracking');
    await expect(page).toHaveURL(new RegExp(`/${role}$`));
  });
}

test('the public landing page does not download platform-only route code', async ({ page }) => {
  const platformRequests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/\/(?:src\/pages\/platform\/|assets\/)Platform(?:Login|Dashboard)(?:-[^/]+)?\.(?:tsx|js)$/.test(path)) {
      platformRequests.push(path);
    }
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Never miss your campus bus again.');
  expect(platformRequests).toEqual([]);

  await page.goto('/super-admin/login');
  await expect(page.getByRole('heading', { name: 'Super Admin sign in' })).toBeVisible();
  expect(platformRequests.some((path) => path.includes('PlatformLogin'))).toBe(true);
  expect(platformRequests.some((path) => path.includes('PlatformDashboard'))).toBe(false);
});
