import { expect, test, type Page } from './support/test';

// Regression coverage for the driver navigation and welcome banner refinements.
// "My Trips" is removed from the top navigation only. Trips stay reachable from the My Bus tile.

const password = 'demo-password-change-me';

async function signInDriver(page: Page) {
  await page.goto('/signin?role=driver');
  await page.getByLabel('Email').fill('driver1@campusbus.test');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/driver$/);
}

test('the driver top navigation no longer lists My Trips and keeps its other items', async ({ page }) => {
  await signInDriver(page);
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await expect(nav.getByRole('link', { name: 'My Trips' })).toHaveCount(0);
  for (const label of ['Dashboard', 'My Bus', 'Live Location', 'Trip History', 'Settings']) {
    await expect(nav.getByRole('link', { name: label, exact: true })).toBeVisible();
  }
  // The unread badge contributes to the accessible name when announcements are unread.
  const announcements = nav.getByRole('link', { name: /^Announcements(?:,? [1-9]\d* unread)?$/ });
  await expect(announcements).toBeVisible();
  await expect(announcements).toHaveAttribute('href', '/driver/announcements');
});

test('trip management stays reachable from the My Bus page', async ({ page }) => {
  await signInDriver(page);
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'My Bus' }).click();
  await page.getByRole('link', { name: 'View Assigned Trips' }).click();
  await expect(page).toHaveURL(/\/driver\/trips$/);
  await expect(page.getByRole('heading', { name: 'My Trips', level: 1 })).toBeVisible();
});

test('My Trips starts the assigned demo bus and returns to its controls without leaving demo mode', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/demo/driver/trips');
  const trip = page.getByRole('region', { name: 'Active trip' });
  await expect(trip).toContainText('CB-05');
  await expect(trip).toContainText('Sunrise Express');
  await trip.getByRole('button', { name: 'Start simulated trip' }).click();
  await expect(trip).toContainText('IN PROGRESS');
  await trip.getByRole('link', { name: 'View trip controls' }).click();
  await expect(page).toHaveURL(/\/demo\/driver$/);
  await expect(page.getByRole('button', { name: 'End Trip', exact: true })).toBeEnabled();
});

test('the desktop driver welcome banner keeps its shared styling without duplicating the account portrait', async ({ page }) => {
  await page.setViewportSize({ width: 1025, height: 900 });
  await signInDriver(page);
  const banner = page.locator('section.nb-welcome.nb-welcome-driver');
  await expect(banner).toBeVisible();
  await expect(banner.getByRole('heading', { name: /Welcome back, / })).toBeVisible();
  await expect(banner.locator('svg, img')).toHaveCount(0);
  await expect(banner).toHaveCSS('grid-template-columns', /^\d+(?:\.\d+)?px$/);
  await expect(page.locator('.nb-profile-btn .nb-avatar')).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Driver navigation' }).locator('.nb-sidebar-portrait')).toBeVisible();
  await expect(page.locator('.nb-ops-greeting')).toHaveCount(0);
  const studentBanner = await page.evaluate(() => {
    const probe = document.createElement('section');
    probe.className = 'nb nb-welcome';
    document.querySelector('.nb')?.appendChild(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  expect(studentBanner).not.toBe('');
  await expect(banner).toHaveCSS('background-color', studentBanner);
});

test('the driver welcome banner does not overflow across the desktop breakpoint', async ({ page }) => {
  await signInDriver(page);
  for (const width of [320, 390, 768, 1024, 1025, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    expect(overflow, `driver dashboard overflow at ${width}px`).toBe(false);
  }
});
