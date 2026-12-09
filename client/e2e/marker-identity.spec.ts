import { expect, test, type Locator, type Page } from './support/test';
import { clientContextOptions } from './support/client';

// Regression: Leaflet's setIcon rebuilds a marker's children, so every selection or status change used to replace
// the .bus-marker element under the pointer. The fix restyles the existing element in place. This spec stamps that
// element and proves the same node survives selection changes, while its class and accessible title update.
const PASSWORD = 'demo-password-change-me';
const PROBE = 'data-identity-probe';

async function signInAsAdmin(page: Page): Promise<void> {
  await page.goto('/signin?role=admin');
  await page.getByLabel('Email').fill('admin@campusbus.test');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 20_000 });
}

/** The outer Leaflet icon for one bus, found by its visible code rather than by DOM position. */
function markerFor(page: Page, code: string): Locator {
  return page.locator('.fleet-marker-wrap').filter({ has: page.locator('.fleet-code', { hasText: new RegExp(`^${code}$`) }) });
}

test('the inner bus marker element keeps its identity across selection updates', async ({ browser }) => {
  const context = await browser.newContext(clientContextOptions());
  const page = await context.newPage();
  await signInAsAdmin(page);
  await page.goto('/admin');

  const busA = markerFor(page, 'CB-01');
  const busB = markerFor(page, 'CB-02');
  await expect(busA).toHaveCount(1, { timeout: 20_000 });
  await expect(busB).toHaveCount(1);

  const innerA = busA.locator('.bus-marker');
  const innerB = busB.locator('.bus-marker');
  await expect(innerA).toHaveCount(1);
  await expect(innerB).toHaveCount(1);

  // Stamp both elements. Any rebuild of the icon creates a new node without this attribute.
  await innerA.evaluate((el, attr) => el.setAttribute(attr, 'A'), PROBE);
  await innerB.evaluate((el, attr) => el.setAttribute(attr, 'B'), PROBE);

  // Select A. Its existing element gains is-selected and keeps the stamp.
  await innerA.click();
  await expect(innerA).toHaveClass(/is-selected/);
  await expect(innerA).toHaveAttribute(PROBE, 'A');
  await expect(busA.locator('.bus-marker')).toHaveCount(1);
  await expect(innerB).not.toHaveClass(/is-selected/);

  // Select B. A loses is-selected but is the same element; B gains is-selected and keeps its stamp.
  await innerB.click();
  await expect(innerB).toHaveClass(/is-selected/);
  await expect(innerB).toHaveAttribute(PROBE, 'B');
  await expect(innerA).not.toHaveClass(/is-selected/);
  await expect(innerA).toHaveAttribute(PROBE, 'A');

  // The accessible title on the outer icon is updated in place with the status text.
  await expect(busA).toHaveAttribute('title', /^Bus CB-01, /);
  await context.close();
});
