import { expect, test } from './support/test';

for (const role of ['student', 'driver'] as const) {
  test(`${role} opens a responsive password recovery form and can return to sign-in`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/signin?role=${role}`);
    const link = page.getByRole('link', { name: 'Forgot password?', exact: true });
    await expect(link).toBeVisible();
    await link.press('Enter');
    await expect(page.getByRole('heading', { name: 'Reset password' })).toBeVisible();
    const email = page.getByRole('textbox', { name: 'Registered email' });
    await email.fill('bad-email');
    await page.getByRole('button', { name: 'Send verification code' }).click();
    expect(await email.evaluate((el: HTMLInputElement) => el.validity.typeMismatch)).toBe(true);
    for (const width of [360, 768, 1440]) {
      await page.setViewportSize({ width, height: 850 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.getByRole('link', { name: 'Back to sign in' }).click();
    await expect(page).toHaveURL(new RegExp(`/signin\\?role=${role}$`));
    await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
  });
}

test('college administrator sign-in does not expose student or driver password recovery', async ({ page }) => {
  await page.goto('/signin?role=admin');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Forgot password?', exact: true })).toHaveCount(0);
});
