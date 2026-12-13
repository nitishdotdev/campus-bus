import { expect, test, type Page, type Response } from './support/test';

/**
 * The release width matrix. It checks that each role's pages work at each width, not just that they fit.
 *
 * Workload. One signed-in session per role, one page load per route. The width changes by resizing the
 * same page, which is what a phone rotating or a window being resized does. Reloading at every width
 * sent about 1,500 requests as one account in under a minute, which is not how people use the app and
 * exhausted the account's request budget. The matrix now sends the workload a person would.
 *
 * At every width it asserts:
 *  - every API response during the route visit is 2xx or 304, so no 401 after sign-in, no 429 and no 5xx;
 *  - the page shows seeded, authenticated data where the route has a known marker (see `marker`);
 *  - no error or authentication state is rendered (a map tile notice is expected offline and is not an error);
 *  - no page-level horizontal overflow and no element past the viewport outside an intentional scroll area;
 *  - no two visible interactive controls overlap, except controls inside a map or a dialog.
 */

const WIDTHS = [320, 360, 375, 390, 414, 430, 480, 768, 820, 1024, 1280, 1440, 1920];
const PASSWORD = 'demo-password-change-me';

interface RouteCheck {
  path: string;
  /** Text that proves authenticated, seeded data is on the page. Routes without a seeded marker set `null`. */
  marker: RegExp | null;
}

const ROLES: Record<string, { email: string; routes: RouteCheck[] }> = {
  student: {
    email: 'student@campusbus.test',
    routes: [
      { path: '/student', marker: null },
      { path: '/student/buses', marker: /CB-01/ },
      { path: '/student/routes', marker: null },
      { path: '/student/schedules', marker: null },
      { path: '/student/announcements', marker: /Demo announcement/ },
      { path: '/student/settings', marker: null },
      { path: '/student/chat', marker: null }
    ]
  },
  driver: {
    email: 'driver1@campusbus.test',
    routes: [
      { path: '/driver', marker: /CB-01/ },
      { path: '/driver/trips', marker: null },
      { path: '/driver/bus', marker: /CB-01/ },
      { path: '/driver/live-location', marker: /CB-01|Live Trip/ },
      { path: '/driver/announcements', marker: /Demo announcement/ },
      { path: '/driver/history', marker: null },
      { path: '/driver/settings', marker: null }
    ]
  },
  admin: {
    email: 'admin@campusbus.test',
    routes: [
      { path: '/admin', marker: /Total buses\s+[1-9]\d*/ },
      { path: '/admin/buses', marker: /CB-01/ },
      { path: '/admin/routes', marker: /Placeholder route A/ },
      { path: '/admin/drivers', marker: null },
      { path: '/admin/trips', marker: null },
      { path: '/admin/assignments', marker: null },
      { path: '/admin/announcements', marker: /Demo announcement/ },
      { path: '/admin/users', marker: null },
      { path: '/admin/students', marker: null },
      { path: '/admin/reports', marker: null },
      { path: '/admin/settings', marker: null },
      { path: '/admin/alerts', marker: null },
      { path: '/admin/chat-reports', marker: null },
      { path: '/admin/activity', marker: null }
    ]
  }
};

/** Error and authentication states that must never appear after a successful sign-in. */
const ERROR_STATE = /went wrong|too many requests|could not load (your|the|notifications|announcements|buses|routes)|not signed in|session (has )?expired|not authori[sz]ed|service unavailable/i;

/** Elements past the viewport edge that no ancestor clips or scrolls. Returns a short list for the failure message. */
async function offenders(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > vw + 1) out.push(`document scrollWidth ${document.documentElement.scrollWidth} > ${vw}`);
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const b = el.getBoundingClientRect();
      if (b.width === 0 || b.height === 0) continue;
      if (b.right > vw + 1 || b.left < -1) {
        let p = el.parentElement;
        let contained = false;
        while (p && p !== document.body) {
          const o = getComputedStyle(p).overflowX;
          if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') {
            contained = true;
            break;
          }
          p = p.parentElement;
        }
        if (!contained) out.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 30)} right=${Math.round(b.right)}`);
      }
    }
    return out.slice(0, 4);
  });
}

/**
 * Visible buttons, links and form fields whose boxes intersect. Nested elements are not overlaps. Map and
 * dialog internals are excluded: map controls sit on the map by design, and dialogs own the screen.
 */
async function controlOverlaps(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const selector = 'a[href], button, input, select, textarea';
    const items = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((el) => {
      if (el.closest('.leaflet-container, .live-map-wrap, .nb-dialog, [role="dialog"], .nb-dialog-backdrop, .sr-only')) return false;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
      if (el.closest('[hidden], [aria-hidden="true"]')) return false;
      const b = el.getBoundingClientRect();
      return b.width > 0 && b.height > 0;
    });
    const out: string[] = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!;
        const b = items[j]!;
        if (a.contains(b) || b.contains(a)) continue;
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (w > 2 && h > 2) {
          const label = (el: HTMLElement) => (el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 24);
          out.push(`"${label(a)}" overlaps "${label(b)}"`);
          if (out.length >= 4) return out;
        }
      }
    }
    return out;
  });
}

for (const [role, cfg] of Object.entries(ROLES)) {
  test(`${role} pages work at every release width with authenticated data`, async ({ page }) => {
    await page.goto(`/signin?role=${role}`);
    await page.getByLabel('Email').fill(cfg.email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 30_000 });

    const failures: string[] = [];
    let responses: { status: number; path: string }[] = [];
    const record = (response: Response) => {
      const url = new URL(response.url());
      if (url.pathname.startsWith('/api/')) responses.push({ status: response.status(), path: url.pathname });
    };
    page.on('response', record);

    try {
      for (const route of cfg.routes) {
        responses = [];
        await page.setViewportSize({ width: WIDTHS[0]!, height: 800 });
        await page.goto(route.path);
        await expect(page.locator('h1').first()).toBeVisible({ timeout: 20_000 });
        // Wait for the first data to settle: the page must have made at least one successful API call.
        await expect.poll(() => responses.some((r) => r.status >= 200 && r.status < 300 && r.path !== '/api/auth/me'), { timeout: 20_000 }).toBe(true);
        // Polling and cancelled requests can keep networkidle pending after the route has rendered.
        // Wait on visible application state instead; never swallow a failed readiness check.
        if (route.marker) await expect(page.locator('body')).toContainText(route.marker, { useInnerText: true });
        await expect(page.locator('main [role="status"]:visible').filter({ hasText: /^Loading\b/i })).toHaveCount(0);

        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: 800 });
          // Let responsive media queries and ResizeObservers run, then measure the settled layout.
          await page.evaluate(async () => {
            await document.fonts.ready;
            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            const transitions = document.getAnimations().filter((animation) => animation instanceof CSSTransition);
            await Promise.allSettled(transitions.map((animation) => animation.finished));
          });
          const where = `${route.path} @${width}`;

          const bad = responses.filter((r) => r.status >= 300 && r.status !== 304);
          if (bad.length) failures.push(`${where}: unexpected API statuses ${bad.map((r) => `${r.status} ${r.path}`).join(', ')}`);

          const text = (await page.locator('main, body').first().innerText()).replace(/Map tiles could not load[^.]*\./g, '');
          const errorHit = text.match(ERROR_STATE);
          if (errorHit) failures.push(`${where}: error state rendered "${errorHit[0]}"`);
          if (route.marker && !route.marker.test(text)) failures.push(`${where}: expected seeded data ${route.marker} not rendered`);

          const found = await offenders(page);
          if (found.length) failures.push(`${where}: overflow ${found.join(' | ')}`);
          if (route.path === '/student/schedules' && width === 1024) {
            const schedule = page.locator('.nb-schedule-card').first();
            const disclosure = schedule.locator('summary');
            await expect(disclosure).toBeVisible();
            await disclosure.click();
            await expect(schedule.locator('.nb-trip-route')).toBeVisible();
            const expanded = await offenders(page);
            if (expanded.length) failures.push(`${where}: expanded overflow ${expanded.join(' | ')}`);
            await disclosure.click();
          }
          const overlaps = await controlOverlaps(page);
          if (overlaps.length) failures.push(`${where}: overlap ${overlaps.join(' | ')}`);
          if (route.path === '/student/buses') {
            const summary = page.getByRole('button', { name: /^Filters & sorting/ });
            const boarding = page.getByLabel('Boarding stop', { exact: true });
            const destination = page.getByLabel('Destination', { exact: true });
            await expect(summary).toBeVisible();
            await expect(boarding).toBeHidden();
            await expect(destination).toBeHidden();
            if (width === WIDTHS[0]) {
              await summary.focus();
              await expect(summary).toBeFocused();
              await summary.press('Enter');
            } else {
              await summary.click();
            }
            await expect(boarding).toBeVisible();
            await expect(destination).toBeVisible();
            await expect(boarding).toHaveAccessibleName('Boarding stop');
            await expect(destination).toHaveAccessibleName('Destination');
            if (width === WIDTHS[0]) {
              await page.keyboard.press('Tab');
              await expect(page.getByLabel('Trip', { exact: true })).toBeFocused();
              await page.keyboard.press('Tab');
              await expect(boarding).toBeFocused();
              await boarding.selectOption('Main Gate (placeholder)');
              await expect(page.getByText('1 matching buses', { exact: true })).toBeVisible();
              await page.getByRole('button', { name: 'Reset filters' }).click();
              await expect(boarding).toHaveValue('');
              await expect(page.getByText('2 matching buses', { exact: true })).toBeVisible();
            }
            const expandedOverflow = await offenders(page);
            if (expandedOverflow.length) failures.push(`${where}: expanded filters overflow ${expandedOverflow.join(' | ')}`);
            const expandedOverlaps = await controlOverlaps(page);
            if (expandedOverlaps.length) failures.push(`${where}: expanded filters overlap ${expandedOverlaps.join(' | ')}`);
            await summary.click();
            await expect(boarding).toBeHidden();
            await expect(destination).toBeHidden();
          }
        }
      }
    } finally {
      page.off('response', record);
    }
    expect(failures, failures.join('\n')).toEqual([]);
  });
}

test.describe('Student mobile filter disclosure', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 800 } });

  test('opens and closes by touch without moving the collapsed layout', async ({ page }) => {
    await page.goto('/demo/student/buses');
    await expect(page.getByRole('heading', { name: 'Available Buses' })).toBeVisible();
    const disclosure = page.getByRole('search', { name: 'Filter buses' });
    const summary = disclosure.getByRole('button', { name: /^Filters & sorting/ });
    const boarding = page.getByLabel('Boarding stop', { exact: true });
    await expect(page.getByRole('list', { name: 'Buses', exact: true }).getByRole('listitem').first()).toBeVisible();
    await expect(boarding).toBeHidden();
    const closedHeight = (await disclosure.boundingBox())!.height;
    await summary.tap();
    await expect(summary).toHaveAttribute('aria-expanded', 'true');
    await expect(boarding).toBeVisible();
    expect((await disclosure.boundingBox())!.height).toBeGreaterThan(closedHeight);
    await summary.tap();
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    await expect(boarding).toBeHidden();
    expect((await disclosure.boundingBox())!.height).toBeCloseTo(closedHeight, 0);
  });
});
