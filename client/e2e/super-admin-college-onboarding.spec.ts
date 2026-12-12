import { expect, test } from './support/test';
import { operationalCollege } from './support/operational-college';

// Real stack, real Super Admin dashboard. The colleges below are created only in the disposable E2E database,
// through the same dashboard controls an operator uses. Nothing here is seeded into migrations or production data.
const OPENED = [
  { name: 'RKGIT, Ghaziabad', slug: 'rkgit-ghaziabad' },
  { name: 'KIET, Ghaziabad', slug: 'kiet-ghaziabad' },
  { name: 'ABES Engineering College, Ghaziabad', slug: 'abes-engineering-college-ghaziabad' },
  { name: 'AKGEC, Ghaziabad', slug: 'akgec-ghaziabad' },
  { name: 'JSS Academy of Technical Education, Noida', slug: 'jss-academy-technical-education-noida' },
  { name: 'GL Bajaj, Greater Noida', slug: 'gl-bajaj-greater-noida' }
];
// Created through the dashboard but never opened for enrollment. It must stay out of the student directory.
const CLOSED = { name: 'Private Ghaziabad Test College', slug: 'private-ghaziabad-test' };
const ORIGIN = 'http://127.0.0.1:5173';

async function createCollege(page: import('@playwright/test').Page, college: { name: string; slug: string }) {
  await page.getByRole('button', { name: 'New college' }).click();
  await page.getByLabel('College name').fill(college.name);
  await page.getByLabel('Slug (lowercase letters, digits and hyphens)').fill(college.slug);
  await page.getByRole('button', { name: 'Create college' }).click();
  await expect(page.getByRole('button', { name: `Manage ${college.name}` })).toBeVisible();
}

test('a Super Admin adds local colleges through the dashboard, opens only chosen ones, and students see only those', async ({ page, browser }) => {
  const operator = await operationalCollege();
  const anonymous = await browser.newContext();
  try {
    const [cookieName, ...cookieValue] = operator.platformCookie.split('=');
    await page.context().addCookies([{ name: cookieName!, value: cookieValue.join('='), url: ORIGIN }]);

    await page.goto('/super-admin/dashboard?view=colleges');
    for (const college of OPENED) {
      await createCollege(page, college);
      await page.getByRole('button', { name: `Manage ${college.name}` }).click();
      const modal = page.getByRole('dialog', { name: `Manage ${college.name}` });
      await modal.getByRole('button', { name: 'Open public enrollment' }).click();
      await modal.getByRole('button', { name: 'Confirm public enrollment' }).click();
      await expect(modal.getByText('Public sign-ups are open.')).toBeVisible();
      await page.keyboard.press('Escape');
    }
    await createCollege(page, CLOSED);

    const student = await anonymous.newPage();
    await student.goto('/signup');
    const search = student.getByLabel('Search colleges');
    const select = student.getByLabel('Your college');
    for (const college of OPENED) {
      await search.fill(college.name);
      await expect(select.locator(`option[value="${college.slug}"]`)).toHaveCount(1);
    }
    await search.fill(CLOSED.name);
    await expect(student.getByRole('status')).toContainText('No colleges match');
    await expect(select.locator(`option[value="${CLOSED.slug}"]`)).toHaveCount(0);

    // Typing or calling the API with the closed college's slug must fail the same way for an ordinary student.
    const forced = await student.request.post(ORIGIN + '/api/auth/signup', {
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      data: { email: 'forced-closed@campusbus.test', fullName: 'Forced closed', password: 'correct horse 1', collegeSlug: CLOSED.slug }
    });
    expect([forced.status(), (await forced.json()).error.code]).toEqual([400, 'COLLEGE_UNAVAILABLE']);

    // A real sign-up through the opened college, with no invitation and no extra personal fields.
    await search.fill(OPENED[0]!.name);
    await expect(select.locator(`option[value="${OPENED[0]!.slug}"]`)).toHaveCount(1);
    await select.selectOption(OPENED[0]!.slug);
    await student.getByLabel('Full name').fill('RKGIT Test Student');
    await student.getByLabel('Email').fill(`rkgit-${operator.tag}@gmail.com`);
    await student.getByLabel('Password (10+ characters)').fill('correct horse 1');
    await student.getByLabel(/I agree to the/).check();
    await student.getByRole('button', { name: 'Create account' }).click();
    await expect(student).toHaveURL(/\/student$/);
    expect((await student.request.get(ORIGIN + '/api/campus')).ok()).toBe(true);
    const campus = await (await student.request.get(ORIGIN + '/api/campus')).json();
    expect(campus.campus.name).toBe(OPENED[0]!.name);
  } finally {
    await anonymous.close();
    await operator.close();
  }
});
