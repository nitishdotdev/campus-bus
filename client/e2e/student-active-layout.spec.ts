import { test, expect } from './support/test';
import { apiCall, newSession, ROUTE_A, signIn } from './support/trip';

test('student tracking, saved routes and trip conversation reflow with an active trip', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const driver = await newSession(browser);
  const folder = process.env.CAMPUSBUS_SCREENSHOTS_DIR;
  let trip: number | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let savedId: number | undefined;
  try {
    // Trip membership persists after a trip ends. Keep history off the shared student fixture.
    const signup = await page.request.post('/api/auth/signup', {
      headers: { origin: 'http://127.0.0.1:5173' },
      data: { fullName: 'Layout Student', email: `layout-${Date.now()}@campusbus.test`, password: 'layout-test-password' }
    });
    expect(signup.status()).toBe(201);
    await signIn(driver.page, 'driver', 'driver1@campusbus.test');
    const started = await apiCall(driver.page, 'POST', '/api/driver/trips', {});
    expect(started.status).toBe(201);
    trip = (started.json as { trip: { id: number } }).trip.id;
    let seq = 0;
    const fix = () => apiCall(driver.page, 'POST', `/api/driver/trips/${trip}/telemetry`, {
      ...ROUTE_A[0], accuracyM: 5, seq: ++seq, recordedAt: new Date().toISOString()
    });
    expect((await fix()).status).toBe(200);
    timer = setInterval(() => { void fix().catch(() => undefined); }, 3500);
    await page.goto('/student/buses');
    const bus = page.locator('.nb-bus-card').filter({hasText: 'CB-01'});
    const target = await bus.locator('.nb-track-bus').getAttribute('href');
    const id = Number(new URL(target!, page.url()).searchParams.get('route'));
    const save = bus.getByRole('button', {name: /save.*route/i});
    await expect(save).toBeEnabled();
    if (await save.getAttribute('aria-pressed') === 'false') {
      await save.click();
      await expect(save).toHaveAttribute('aria-pressed', 'true');
      savedId = id;
    }
    await bus.getByRole('button', {name: /Save bus CB-01/}).click();
    await page.reload();
    await expect(bus.getByRole('button', {name: /Save bus CB-01/})).toHaveAttribute('aria-pressed','true');
    await page.getByRole('button', {name: 'Saved buses', exact: true}).click();
    await expect(page.locator('.nb-bus-card')).toHaveCount(1);
    for (const [name, url, ready] of [
      ['dashboard', target!, '.nb-tracked-body'],
      ['routes', '/student/routes', '.nb-card-title'],
      ['chat', '/student/chat?trip=' + trip, '.nb-chat-composer'],
    ] as const) {
      await page.goto(url);
      await expect(page.locator(ready).first()).toBeVisible();
      if (name === 'dashboard') {
        const follow = page.getByRole('button', {name: 'Follow bus'});
        await follow.click();
        await expect(follow).toHaveAttribute('aria-pressed', 'true');
        await page.getByRole('button', {name: 'Recenter on selected bus'}).click();
        await page.getByRole('button', {name: 'Fit route'}).click();
        await expect(follow).toHaveAttribute('aria-pressed', 'false');
      }
      if (name === 'chat') {
        await page.getByRole('textbox', {name: 'Message'}).fill('Waiting at the first stop.');
        await page.getByRole('button', {name: 'Send message'}).click();
        await expect(page.locator('.nb-chat-messages')).toContainText('Waiting at the first stop.');
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      for (const width of [320,390,768,1440]) {
        await page.setViewportSize({width, height: width === 768 ? 1024 : 844});
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        if (folder) await page.screenshot({path: `${folder}/chromium/active-${name}-${width}.png`, fullPage: true, animations: 'disabled'});
      }
    }
  } finally {
    clearInterval(timer);
    if (savedId) await apiCall(page, 'DELETE', '/api/saved-routes/' + savedId);
    if (trip) await apiCall(driver.page, 'POST', '/api/driver/trips/' + trip + '/end', {});
    await driver.context.close();
  }
});

test('boarding preferences and announcement reads persist through student navigation', async ({ page }) => {
  const signup = await page.request.post('/api/auth/signup', {
    headers: { origin: 'http://127.0.0.1:5173' },
    data: { fullName: 'Preference Student', email: `preferences-${Date.now()}@campusbus.test`, password: 'student-test-password' }
  });
  expect(signup.status()).toBe(201);
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/student/buses');
  const filter = page.getByRole('group', {name: 'Quick bus filters'});
  await filter.getByRole('button', {name: 'Scheduled'}).click();
  await expect(page).toHaveURL(/trip=scheduled/);
  await page.getByRole('link', {name: /View route for/}).first().click();
  const stop = page.getByLabel('Preferred boarding stop');
  const [id] = await stop.selectOption({index: 1});
  await page.getByRole('button', { name: 'Set as preferred route' }).click();
  await expect(page.getByText('Boarding preference saved.')).toBeVisible();
  await page.reload();
  await expect(stop).toHaveValue(id!);
  await page.getByRole('button', {name: 'Clear preference'}).click();
  await expect(page.getByText('Boarding preference cleared.')).toBeVisible();

  await page.goto('/student/announcements');
  await page.getByRole('button', {name: /^Unread/}).click();
  // Other workflows can publish notices in this campus before this test runs.
  const list = page.getByRole('list', { name: 'Announcements' });
  const unread = list.getByRole('button', { name: /^Mark as read/ });
  await expect(unread.first()).toBeVisible();
  const count = await unread.count();
  await unread.first().click();
  await expect(unread).toHaveCount(count - 1);
  if (count > 1) {
    await page.getByRole('button', { name: `Mark all as read (${count - 1})` }).click();
  }
  await expect(page.getByText('No unread announcements.')).toBeVisible();
  await page.reload();
  await expect(list.getByText('Read', { exact: true })).toHaveCount(count);
  await expect(unread).toHaveCount(0);
});
