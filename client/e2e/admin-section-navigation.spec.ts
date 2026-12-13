import { expect, test } from '@playwright/test';

test('admin can jump to assignment and history rows, then return focus to the selected trip', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/demo/admin/assignments');
  const sections = page.getByRole('navigation', { name: 'Trip sections' });
  await sections.getByRole('link', { name: 'Assignments' }).click();
  await expect(page.getByRole('heading', { name: 'Assignments', exact: true })).toBeInViewport();
  await sections.getByRole('link', { name: 'History' }).click();
  const history = page.getByRole('table', { name: 'Recent trips' });
  const trigger = history.getByRole('button', { name: /Details for trip/ }).first();
  await trigger.click();
  const details = page.getByRole('heading', { name: 'Trip details' });
  await expect(details).toBeFocused();
  await expect(details).toBeInViewport();
  await page.getByRole('button', { name: 'Close details' }).click();
  await expect(trigger).toBeFocused();
  await expect(details).toHaveCount(0);
});

test('schedule shortcut respects unsaved times and focuses the intended route', async ({ page }) => {
  await page.goto('/demo/admin/routes');
  await page.getByRole('link', { name: 'Routes & schedules' }).click();
  const list = page.getByRole('table', { name: 'Routes', exact: true });
  const times = page.locator('#route-times');
  const schedules = list.getByRole('button', { name: /^Schedule for / });
  await schedules.first().click();
  await expect(times).toBeFocused();
  await times.fill('06:41');
  await schedules.nth(1).click();
  const confirm = page.getByRole('alertdialog', { name: 'Discard unsaved route changes?' });
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(times).toHaveValue('06:41');
  await schedules.nth(1).click();
  await confirm.getByRole('button', { name: 'Discard and open route' }).click();
  await expect(times).toBeFocused();
  await expect(times).not.toHaveValue('06:41');
  await expect(list.locator("tbody tr").nth(1)).toHaveAttribute('aria-current', 'true');
});
