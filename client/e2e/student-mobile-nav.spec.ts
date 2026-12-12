import { test, expect } from './support/test';

// Regression coverage for the student mobile navigation and profile cleanup.
// Phones (<=767px): theme toggle hidden, icon-only navigation with accessible names kept.
// Desktop: theme toggle still available. The "STUDENT" tag under the portrait is gone everywhere.

async function signInStudent(page: import('@playwright/test').Page) {
  await page.context().route('https://**.tile.openstreetmap.org/**', (route) => route.abort());
  await page.goto('/signin?role=student');
  await page.getByLabel('Email').fill('student@campusbus.test');
  await page.locator('input[type=password]').fill('demo-password-change-me');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('heading', { name: /Welcome,/ })).toBeVisible();
  await expect(page.getByRole('link', { name: 'CampusBus home' }).locator('img.cb-logo')).toHaveAttribute('src', '/brand/campusbus-logo.svg');
}

test('student theme toggle is hidden on phones and visible on desktop', async ({ page }) => {
  await signInStudent(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.nb-theme-desktop')).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator('.nb-theme-desktop .cb-theme')).toBeVisible();
});

test('phone navigation is icon-only but every link keeps its accessible name', async ({ page }) => {
  await signInStudent(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  const navigation = page.getByRole('navigation', { name: 'Primary' });
  await expect(navigation).toBeVisible();
  const labels = ['Dashboard', 'Available Buses', 'Saved Routes', 'Bus Chat', 'Schedules', 'Announcements', 'Settings'];
  for (const label of labels) {
    const link = navigation.getByRole('link', { name: new RegExp(label) });
    await expect(link).toHaveAccessibleName(new RegExp(label));
    // The label is visually hidden with a 1px clipped box, so only the icon is seen on phones.
    const box = await link.locator('.nb-navlabel').boundingBox();
    expect(box?.width ?? 0, `${label} label width`).toBeLessThanOrEqual(1);
  }
});

test('the STUDENT role tag under the profile portrait is removed', async ({ page }) => {
  await signInStudent(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator('.nb-student-tag')).toHaveCount(0);
  await expect(page.locator('.nb-sidebar-top .nb-sidebar-portrait')).toBeVisible();
});

test('phone navigation has no horizontal overflow at the smallest widths', async ({ page }) => {
  await signInStudent(page);
  for (const width of [320, 375, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    expect(overflow, `overflow at ${width}px`).toBe(false);
    await page.getByRole('button', { name: 'Close menu', exact: true }).click();
  }
});
