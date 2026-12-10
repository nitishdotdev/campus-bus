import { expect, test, type Page } from './support/test';

// The release width matrix from the UI brief. Every role page must have no page-level horizontal overflow and no
// element extending past the viewport outside an intentional scroll container, at each width.
const WIDTHS = [320, 360, 390, 430, 768, 1024, 1280, 1440, 1920];
const PASSWORD = 'demo-password-change-me';
const ROLES = {
  student: {
    email: 'student@campusbus.test',
    routes: ['/student/buses', '/student/routes', '/student/schedules', '/student/announcements', '/student/settings', '/student/chat']
  },
  driver: {
    email: 'driver1@campusbus.test',
    routes: ['/driver/trips', '/driver/bus', '/driver/live-location', '/driver/announcements', '/driver/history', '/driver/settings']
  },
  admin: {
    email: 'admin@campusbus.test',
    routes: ['/admin', '/admin/buses', '/admin/routes', '/admin/drivers', '/admin/trips', '/admin/announcements', '/admin/users', '/admin/reports', '/admin/settings', '/admin/alerts', '/admin/chat-reports', '/admin/activity']
  }
} as const;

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

for (const [role, cfg] of Object.entries(ROLES)) {
  test(`${role} pages have no horizontal overflow at any release width`, async ({ page }) => {
    await page.goto(`/signin?role=${role}`);
    await page.getByLabel('Email').fill(cfg.email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 30_000 });

    const failures: string[] = [];
    for (const path of cfg.routes) {
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(path);
        await expect(page.locator('h1').first()).toBeVisible({ timeout: 20_000 });
        const found = await offenders(page);
        if (found.length) failures.push(`${path} @${width}: ${found.join(' | ')}`);
      }
    }
    expect(failures, failures.join('\n')).toEqual([]);
  });
}
