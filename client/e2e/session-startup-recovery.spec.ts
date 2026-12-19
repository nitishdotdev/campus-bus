import { expect, test } from './support/test';

test('a protected route stays in place during a temporary proxy failure', async ({ page }) => {
  let available = false;
  const attempts: number[] = [];
  await page.route('**/api/auth/me', (route) => {
    expect(route.request().method()).toBe('GET');
    attempts.push(Date.now());
    return available
      ? route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } })
      : route.fulfill({ status: 502, json: {} });
  });

  await page.goto('/student');
  await expect(page.getByRole('status').filter({ hasText: 'Reconnecting to CampusBus' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'CampusBus is temporarily unavailable' })).toBeVisible();
  await expect(page).toHaveURL(/\/student$/);
  const settled = attempts.length;
  // The development-only StrictMode pass may send one aborted initial check.
  expect(settled).toBeGreaterThanOrEqual(3);
  expect(settled).toBeLessThanOrEqual(4);
  const [first, second, third] = attempts.slice(-3);
  if (first === undefined || second === undefined || third === undefined) throw new Error('Expected three session-check attempts');
  expect(second - first).toBeGreaterThanOrEqual(450);
  expect(third - second).toBeGreaterThanOrEqual(900);

  available = true;
  await page.getByRole('button', { name: 'Try again' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/signin\?role=student$/);
  expect(attempts).toHaveLength(settled + 1);
});

test('a recovered session still requires a server-mandated password change', async ({ page }) => {
  let available = false;
  await page.route('**/api/auth/me', (route) => available
    ? route.fulfill({ json: {
      user: { id: 42, email: 'fixture@example.invalid', fullName: 'Fixture Driver', role: 'driver' },
      csrfToken: 'synthetic-token',
      mustChangePassword: true,
      scope: 'college'
    } })
    : route.fulfill({ status: 503, json: { error: { code: 'BACKEND_UNAVAILABLE' } } }));
  await page.goto('/driver');
  await expect(page.getByRole('status').filter({ hasText: 'Reconnecting to CampusBus' })).toBeVisible();
  available = true;
  await expect(page).toHaveURL(/\/account\/password$/);
  await expect(page.getByRole('heading', { name: 'Set a new password' })).toBeVisible();
});

for (const status of [401, 403]) {
  test(`authorization response ${status} does not offer reconnect`, async ({ page }) => {
    let reads = 0;
    await page.route('**/api/auth/me', (route) => {
      reads++;
      return route.fulfill({ status, json: {} });
    });
    await page.goto('/student');
    await expect(page).toHaveURL(/\/signin\?role=student$/);
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    expect(reads).toBeLessThanOrEqual(2);
  });
}
