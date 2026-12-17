import type { Role } from '@campusbus/shared';
import { expect, test, type Page } from './support/test';
import { accessibilityScan } from './support/accessibility';
import { clientContextOptions } from './support/client';

// Responsive checks at the widths required for release. Each page is loaded at each width and
// must have no page-level horizontal scroll, no element extending past the viewport outside an
// intentional scroll container, and no serious or critical axe violations.
const PASSWORD = 'demo-password-change-me';
const WIDTHS = [320, 360, 390, 768, 1280];

async function signIn(page: Page, role: Role, email: string, password: string) {
  await page.goto(`/signin?role=${role}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 20_000 });
}

/** Elements that extend past the viewport and are not inside a scroll container. */
async function overflowOffenders(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > vw + 1) out.push(`page scrollWidth ${document.documentElement.scrollWidth} > ${vw}`);
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > vw + 1 || r.left < -1) {
        let p: Element | null = el.parentElement;
        let contained = false;
        while (p && p !== document.body) {
          const o = getComputedStyle(p).overflowX;
          if (o === 'auto' || o === 'scroll' || o === 'hidden') {
            contained = true;
            break;
          }
          p = p.parentElement;
        }
        if (!contained) out.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} right=${Math.round(r.right)}`);
      }
    }
    return out.slice(0, 8);
  });
}

/** Wait for loading indicators, fonts and two frames before measuring overflow or running axe. */
async function waitForLayout(page: Page): Promise<void> {
  await expect(page.locator('main [role="status"]:visible').filter({ hasText: /^Loading\b/i })).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

async function seriousViolations(page: Page): Promise<string[]> {
  const r = await accessibilityScan(page).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  return r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes[0]?.target.join(' ')}`);
}

for (const width of WIDTHS) {
  test.describe(`layout at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } });

    test('sign-in, student, live route and driver pages', async ({ page, browser }) => {
      const problems: string[] = [];
      await page.goto('/signin?role=student');
      await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
      problems.push(...(await overflowOffenders(page)).map((o) => `/signin ${o}`));
      problems.push(...(await seriousViolations(page)).map((v) => `/signin ${v}`));

      await signIn(page, 'student', 'student@campusbus.test', PASSWORD);
      for (const path of ['/student', '/student/routes/1']) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await waitForLayout(page);
        problems.push(...(await overflowOffenders(page)).map((o) => `${path} ${o}`));
        problems.push(...(await seriousViolations(page)).map((v) => `${path} ${v}`));
      }

      const driverContext = await browser.newContext({ ...clientContextOptions(),  viewport: { width, height: 800 } });
      try {
        const driver = await driverContext.newPage();
        await signIn(driver, 'driver', 'driver1@campusbus.test', PASSWORD);
        await driver.goto('/driver');
        await expect(driver.getByRole('heading', { level: 1 })).toBeVisible();
        problems.push(...(await overflowOffenders(driver)).map((o) => `/driver ${o}`));
        problems.push(...(await seriousViolations(driver)).map((v) => `/driver ${v}`));
      } finally {
        await driverContext.close();
      }

      expect(problems).toEqual([]);
    });

    test('admin pages', async ({ page }) => {
      const problems: string[] = [];
      await signIn(page, 'admin', 'admin@campusbus.test', PASSWORD);
      for (const path of ['/admin', '/admin/buses', '/admin/drivers', '/admin/students', '/admin/routes', '/admin/assignments', '/admin/alerts']) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await waitForLayout(page);
        problems.push(...(await overflowOffenders(page)).map((o) => `${path} ${o}`));
        problems.push(...(await seriousViolations(page)).map((v) => `${path} ${v}`));
      }
      expect(problems).toEqual([]);
    });
  });
}
