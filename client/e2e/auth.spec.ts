import { expect, test } from './support/test';
import { accessibilityScan } from './support/accessibility';

const viewports = [[320, 640], [375, 812], [390, 844], [430, 932], [768, 1024], [1024, 768], [1280, 720], [1366, 768], [1440, 900], [1920, 1080]] as const;

for (const [width, height] of viewports) {
  test(`role cards fit and reflow at ${width} × ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/choose-role');
    await expect(page.getByRole('heading', { name: 'Choose Your Role' })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const cards = await page.locator('.cb-role-card').evaluateAll(nodes => nodes.map(node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      const action = node.querySelector('a')!.getBoundingClientRect();
      return { x, y, width, height, actionY: action.y, actionWidth: action.width };
    }));
    expect(cards).toHaveLength(3);
    const [student, driver, admin] = cards;
    if (!student || !driver || !admin) throw new Error('expected three role cards');
    if (width >= 1024) {
      expect(student.y).toBe(driver.y);
      expect(student.y).toBe(admin.y);
      expect(student.height).toBe(admin.height);
      expect(student.actionY).toBeCloseTo(admin.actionY, 0);
      expect(student.actionY + 44).toBeLessThanOrEqual(height);
      expect(student.actionWidth).toBeCloseTo(admin.actionWidth, 0);
    } else if (width >= 768) {
      expect(student.y).toBe(driver.y);
      expect(admin.y).toBeGreaterThan(driver.y);
      expect(admin.x + admin.width / 2).toBeCloseTo(width / 2, 0);
    } else {
      expect(student.y).toBeLessThan(driver.y);
      expect(driver.y).toBeLessThan(admin.y);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

const roles = [
  ['Student', 'student', 'student@campusbus.test'],
  ['Driver', 'driver', 'driver1@campusbus.test'],
  ['Admin', 'admin', 'admin@campusbus.test'],
] as const;

for (const [label, role, email] of roles) {
  test(`${label} sign-in and public-page redirect`, async ({ page }) => {
    await page.goto('/choose-role');
    await page.getByRole('region', { name: label, exact: true }).getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`role=${role}$`));
    const signup = page.getByRole('link', { name: 'Create an account' });
    if (role === 'student') await expect(signup).toBeVisible();
    else await expect(signup).toHaveCount(0);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill('demo-password-change-me');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(new RegExp(`/${role}$`));
    await page.goto('/choose-role');
    await expect(page).toHaveURL(new RegExp(`/${role}$`));
  });
}

test('registration is student-only and opens the student dashboard', async ({ page }) => {
  await page.goto('/choose-role?intent=signup');
  await expect(page.getByRole('link', { name: 'Continue as Driver' })).toHaveAttribute('href', '/signin?role=driver');
  await expect(page.getByRole('link', { name: 'Admin Login' })).toHaveAttribute('href', '/signin?role=admin');
  await page.getByRole('link', { name: 'Continue as Student' }).click();
  await expect(page).toHaveURL(/\/signup$/);
  await expect(page.getByLabel('College invitation code')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Create account' })).toBeDisabled();
  await page.getByLabel('Search colleges').fill('Existing');
  await page.getByLabel('Your college').selectOption('existing-campus');
  await page.getByLabel('Full name').fill('Auth Test Student');
  await page.getByLabel('Email').fill('auth-registration@campusbus.test');
  await page.getByLabel('Password (10+ characters)').fill('demo-password-change-me');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Accept the Terms of Service and Privacy Policy to continue.')).toBeVisible();
  await expect(page).toHaveURL(/\/signup$/);
  await page.getByLabel(/I agree to the/).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/student$/);
});

test('selected role cannot grant access and an expired session returns to sign-in', async ({ page, context }) => {
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/signin\?role=admin$/);
  await page.getByLabel('Email').fill('student@campusbus.test');
  await page.getByLabel('Password', { exact: true }).fill('demo-password-change-me');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('incorrect for this sign-in role');
  await expect(page).toHaveURL(/\/signin\?role=admin$/);
  expect((await context.cookies()).some(({ name }) => name === 'cb_session')).toBe(false);
  await page.goto('/signin?role=student');
  await page.getByLabel('Email').fill('student@campusbus.test');
  await page.getByLabel('Password', { exact: true }).fill('demo-password-change-me');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/student$/);
  await page.goto('/driver');
  await expect(page).toHaveURL(/\/student$/);
  await page.goto('/account/password');
  await page.getByLabel('Current password').fill('demo-password-change-me');
  await page.getByLabel('New password (10+ characters)', { exact: true }).fill('unused-password-change');
  await page.getByLabel('Confirm new password').fill('unused-password-change');
  await context.clearCookies();
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page).toHaveURL(/\/signin\?role=student$/);
});

test('sign-in without a valid role goes to role selection', async ({ page }) => {
  for (const path of ['/signin', '/signin?role=operator']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/choose-role$/);
    await expect(page.getByRole('heading', { name: 'Choose Your Role' })).toBeVisible();
  }
});

test('password visibility, invalid credentials and account recovery guidance', async ({ page }) => {
  await page.goto('/signin?role=driver');
  await page.getByLabel('Email').fill('driver1@campusbus.test');
  const password = page.getByLabel('Password', { exact: true });
  await password.fill('incorrect-password');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide password' }).click();
  await expect(password).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByText('Need help signing in?', { exact: true }).click();
  await expect(page.getByText(/temporary password for a student or driver/)).toBeVisible();
  await page.getByRole('link', { name: 'Back to Role Selection' }).click();
  await page.getByRole('link', { name: 'Return to Home Page' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/');
});

test('keyboard focus, both themes, persistent preference and accessible forms', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    // Map tiles load from an external host; if it is unreachable the map shows its own notice, so those requests are not app errors.
    const tile = URL.parse(message.location().url)?.hostname === 'tile.openstreetmap.org';
    if (message.type() === 'error' && !tile && !(message.location().url.endsWith('/api/auth/me') && message.text().includes('401'))) errors.push(message.text());
  });
  await page.goto('/choose-role');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Back to Home' })).toBeFocused();
  await page.keyboard.press('Tab');
  const theme = page.getByRole('button', { name: 'Dark theme' });
  await expect(theme).toBeFocused();
  const audit = () => accessibilityScan(page).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect((await audit()).violations.map(({ id }) => id)).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(theme).toHaveAttribute('aria-pressed', 'true');
  expect((await audit()).violations.map(({ id }) => id)).toEqual([]);
  await page.getByRole('link', { name: 'Continue as Student' }).click();
  await expect(theme).toHaveAttribute('aria-pressed', 'true');
  expect((await audit()).violations.map(({ id }) => id)).toEqual([]);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('navigation').getByRole('link', { name: 'Login/Signup' }).click();
  await expect(theme).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('link', { name: 'Continue as Student' }).click();
  await page.getByLabel('Email').fill('student@campusbus.test');
  await page.getByLabel('Password', { exact: true }).fill('demo-password-change-me');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/student$/);
  await expect(theme).toHaveAttribute('aria-pressed', 'true');
  expect((await audit()).violations.map(({ id }) => id)).toEqual([]);
  await theme.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(errors).toEqual([]);
});
