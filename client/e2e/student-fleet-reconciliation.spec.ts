import { expect, test } from './support/test';
import { signIn } from './support/trip';

test('a delayed fleet snapshot cannot mark positions current after a newer refresh failed', async ({ page }) => {
  await signIn(page, 'student', 'student@campusbus.test');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let failing = false;
  let captured = 0;
  let delivered = 0;
  await page.route('**/api/buses', async (route) => {
    if (failing) {
      await route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Temporarily unavailable' } } });
      return;
    }
    // Capture real, older server answers before the failure. Hold their delivery to this page only.
    const original = await route.fetch();
    if (!original.ok()) throw new Error('Expected a successful initial fleet snapshot.');
    captured++;
    await gate;
    await route.fulfill({ response: original });
    delivered++;
  });
  try {
    await page.goto('/student/buses');
    await expect(page.getByRole('heading', { name: 'Available Buses' })).toBeVisible();
    await expect.poll(() => captured).toBeGreaterThan(0);
    failing = true;
    const unavailable = page.getByText('Could not load buses. Retrying automatically.');
    await expect(unavailable).toBeVisible({ timeout: 20_000 });
    release();
    await expect.poll(() => delivered).toBe(captured);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    // Use a direct assertion; waiting for the next poll would conceal the stale interval.
    expect(await unavailable.isVisible()).toBe(true);
    expect(await page.getByText(/matching buses/).count()).toBe(0);
  } finally {
    release();
  }
});
