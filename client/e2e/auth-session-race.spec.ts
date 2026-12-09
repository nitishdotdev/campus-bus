import { expect, test, type Route } from './support/test';
import { clientContextOptions } from './support/client';

// Regression for the recurring administrator sign-in failure in CI. The app sends GET /api/auth/me
// when it loads. That request is sent before the user signs in, so it carries no session cookie and
// the server answers 401. If the answer arrives after a successful sign-in, it must not clear the
// signed-in user: before the fix it did, and the administrator route bounced back to /signin.
const PASSWORD = 'demo-password-change-me';

test('a session check answered after sign-in does not sign the administrator out', async ({ browser }) => {
  const context = await browser.newContext(clientContextOptions());
  const page = await context.newPage();

  // Hold the initial session checks until the sign-in has completed. StrictMode in development sends two.
  const held: Route[] = [];
  let holding = true;
  await page.route('**/api/auth/me', async (route) => {
    if (holding) held.push(route);
    else await route.continue();
  });

  await page.goto('/signin?role=admin');
  await page.getByLabel('Email').fill('admin@campusbus.test');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
  expect(held.length).toBeGreaterThan(0);

  // Release the stale answers: they were sent before the cookie existed, so they are 401.
  holding = false;
  for (const route of held) {
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } })
    });
  }

  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 20_000 });
  // Give a stale redirect time to happen before asserting the administrator is still on the dashboard.
  await page.waitForTimeout(1_000);
  await expect(page).toHaveURL(/\/admin$/);
  await context.close();
});
