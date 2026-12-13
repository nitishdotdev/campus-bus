import { expect, test } from './support/test';

// Use the agreed phone-only breakpoint, below the 768px tablet width.
// If the CSS uses a different agreed value, update this constant and boundary cases together.
const phoneMax = 767;
const widths = [320, 360, 375, 390, 414, 425, 430, 480, 481, 767, 768, 820, 821, 950, 951, 1024, 1280, 1440, 1920];

test('landing highlights disappear only on phones and clear the hero actions elsewhere', async ({ page }) => {
  await page.addInitScript(() => {
    if (!PerformanceObserver.supportedEntryTypes.includes('layout-shift')) return;
    let score = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as PerformanceEntry & { value: number; hadRecentInput: boolean };
        if (!shift.hadRecentInput) score += shift.value;
      }
      document.documentElement.dataset.heroLayoutShift = String(score);
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  const highlights = page.locator('.lp-hero-stickers');
  const tracking = page.locator('.lp-preview');
  const actions = page.locator('.lp-hero-actions');
  const badges = highlights.locator('li');
  await expect(badges).toHaveText(['Live GPS', 'Real-time', '3 roles']);
  const initialShift = await page.locator('html').getAttribute('data-hero-layout-shift');
  if (initialShift !== null) expect(Number(initialShift)).toBeLessThan(0.1);

  for (const width of widths) {
    await test.step(`${width}px`, async () => {
      await page.setViewportSize({ width, height: 844 });
      await expect(actions.getByRole('link', { name: /About CampusBus/i })).toBeVisible();
      await expect(tracking).toBeVisible();

      if (width <= phoneMax) {
        await expect(highlights).toBeHidden();
      } else {
        await expect(highlights).toBeVisible();
      }

      const result = await page.locator('.lp-hero').evaluate((hero) => {
        const group = hero.querySelector<HTMLElement>('.lp-hero-stickers')!;
        const row = hero.querySelector<HTMLElement>('.lp-hero-actions')!;
        const copy = hero.querySelector<HTMLElement>('.lp-hero-copy')!;
        const preview = hero.querySelector<HTMLElement>('.lp-preview-frame')!;
        const ctaRects = Array.from(row.querySelectorAll('a, button'), (el) => el.getBoundingClientRect());
        const badgeRects = Array.from(group.querySelectorAll('li'), (el) => el.getBoundingClientRect());
        const previewRect = preview.getBoundingClientRect();
        const right = document.documentElement.clientWidth;
        const intersects = (a: DOMRect, b: DOMRect) =>
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        return {
          overflow: document.documentElement.scrollWidth - right,
          hiddenGap: copy.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom,
          hiddenBoxes: group.getClientRects().length,
          previewOverlap: badgeRects.some((rect) => intersects(rect, previewRect)),
          ctaClearance: Math.min(...badgeRects.map((b) => b.top)) - Math.max(...ctaRects.map((a) => a.bottom)),
          badgesWithinViewport: badgeRects.every((b) => b.left >= -1 && b.right <= right + 1),
          badgesOverlap: badgeRects.some((a, i) => badgeRects.slice(i + 1).some((b) => intersects(a, b)))
        };
      });

      expect(result.overflow).toBeLessThanOrEqual(1);
      if (width <= phoneMax) {
        expect(result.hiddenBoxes).toBe(0); // opacity/visibility alone must not leave a row.
        expect(Math.abs(result.hiddenGap)).toBeLessThanOrEqual(2);
      } else {
        expect(result.ctaClearance).toBeGreaterThanOrEqual(4);
        expect(result.badgesWithinViewport).toBe(true);
        expect(result.badgesOverlap).toBe(false);
        expect(result.previewOverlap).toBe(false);
      }
      if (process.env.CAMPUSBUS_CAPTURE === '1' && (width === 390 || width === 1440)) {
        await page.screenshot({ path: `dashboard-evidence/landing-hero-after-${width}.jpg`, quality: 86, animations: 'disabled' });
      }
    });
  }
});
