import { expect, test, type Page } from '@playwright/test';

// These tests inject exact failed responses; service-worker-owned requests can bypass Playwright routing.
// The rest of the browser suite uses the real service worker unchanged.
test.use({ serviceWorkers: 'block' });

async function student(page: Page) {
  await page.goto('/signin?role=student');
  await page.getByLabel('Email').fill('student@campusbus.test');
  await page.getByLabel('Password', { exact: true }).fill('demo-password-change-me');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/student$/);
}

test('a failed session check preserves the protected URL and provides a working retry', async ({ page }) => {
  await page.route('**/api/auth/me', (route) => route.fulfill({ status: 503, contentType: 'text/html', body: 'Temporarily unavailable' }));
  await page.goto('/student/schedules');
  await expect(page.getByRole('heading', { name: 'Could not check your session' })).toBeVisible();
  await expect(page).toHaveURL(/\/student\/schedules$/);
  await page.unroute('**/api/auth/me');
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page).toHaveURL(/\/signin\?role=student$/);
});

test('logout does not claim success on proxy HTML and succeeds on a confirmed retry', async ({ page }) => {
  await student(page);
  await page.route('**/api/auth/logout', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html>Service starting</html>' }));
  const logout = page.getByRole('button', { name: 'Logout', exact: true });
  await logout.click();
  await expect(page.getByText('Sign-out failed. Check your connection and try again.')).toBeVisible();
  await expect(page).toHaveURL(/\/student$/);
  await page.unroute('**/api/auth/logout');
  await logout.click();
  await expect(page).toHaveURL((url) => url.pathname === '/');
  await page.goto('/student');
  await expect(page).toHaveURL(/\/signin\?role=student$/);
});

test('a failed first fleet response never masquerades as an empty college', async ({ page }) => {
  await student(page);
  await page.route('**/api/buses', (route) => route.fulfill({ status: 503, contentType: 'text/html', body: 'Unavailable' }));
  await page.goto('/student/buses');
  await expect(page.getByText('Bus availability could not be confirmed.', { exact: false })).toBeVisible();
  await expect(page.getByText('Your college has no buses to display.')).toHaveCount(0);
  await expect(page.getByText('0 matching buses')).toHaveCount(0);
  await page.unroute('**/api/buses');
  await page.route('**/api/buses', (route) => route.fulfill({ json: { buses: [] } }));
  await expect(page.getByText('Your college has no buses to display.')).toBeVisible({ timeout: 20_000 });
});

test('a server-confirmed missing session clears the open dashboard without a reload', async ({ page, context }) => {
  await student(page);
  await expect(page.getByRole('heading', { name: /^Welcome,/ })).toBeVisible();
  const denied = page.waitForResponse((response) =>
    new URL(response.url()).pathname.startsWith('/api/') && response.status() === 401, { timeout: 25_000 });
  await context.clearCookies();
  // The open dashboard makes a normal background read; no navigation or hard reload is needed.
  await denied;
  await expect(page).toHaveURL(/\/signin\?role=student$/);
  await expect(page.getByRole('heading', { name: /^Welcome,/ })).toHaveCount(0);
});
