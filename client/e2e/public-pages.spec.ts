import { expect, test } from './support/test';
import { accessibilityScan } from './support/accessibility';

const pages = [
  ['/how-it-works', 'Your campus journey, simplified.', 'How It Works | CampusBus'],
  ['/about', 'About CampusBus', 'About CampusBus'],
  ['/faq', 'Frequently Asked Questions', 'Frequently Asked Questions | CampusBus'],
  ['/code-of-conduct', 'Code of Conduct', 'Code of Conduct | CampusBus'],
  ['/privacy', 'Privacy Policy', 'Privacy Policy | CampusBus'],
  ['/terms', 'Terms of Service', 'Terms of Service | CampusBus'],
  ['/contact', 'Contact CampusBus', 'Contact & Support | CampusBus'],
] as const;

for (const [path, heading, title] of pages) {
  test(`${path} loads directly, refreshes and fits every target width`, async ({ page }) => {
    await page.goto(path);
    const mainHeading = page.getByRole('heading', { level: 1 });
    await expect(mainHeading).toHaveText(heading);
    const wordmark = page.getByRole('banner').getByRole('link', { name: 'CampusBus', exact: true });
    await expect(wordmark).toHaveAttribute('href', '/');
    await expect(wordmark.locator('.cb-wordmark-badge')).toHaveText('Bus');
    await expect(wordmark.locator('.cb-wordmark-badge')).toHaveCSS('font-style', 'italic');
    await expect(page).toHaveTitle(title);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `https://mycampusbus.vercel.app${path}`);
    await page.reload();
    await expect(mainHeading).toHaveText(heading);

    for (const width of [320, 375, 390, 768, 1024, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(mainHeading).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} at ${width}px`).toBeLessThanOrEqual(width);
    }

    const audit = () => accessibilityScan(page).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect((await audit()).violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }))).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Menu' }).click();
    expect((await audit()).violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }))).toEqual([]);
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Features' }).click();
    await expect(page).toHaveURL(/\/features$/);
    await expect(page.locator('main')).toBeFocused();
    await expect(mainHeading).toHaveText('CampusBus features');
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://mycampusbus.vercel.app/features');
  });
}

test('mobile landing footer keeps four links together without changing other footers', async ({ page }) => {
  const footer = page.getByRole('navigation', { name: 'Footer navigation' });
  const links = footer.getByRole('link');
  await page.goto('/');
  for (const width of [320, 390, 480]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(links).toHaveText(['FAQ', 'Privacy', 'Terms', 'Contact']);
    const boxes = await links.evaluateAll((anchors) => anchors.map((a) => {
      const { top, right, left, height } = a.getBoundingClientRect();
      return { top, right, left, height };
    }));
    for (const box of boxes) {
      expect(Math.abs(box.top - boxes[0]!.top), `links align at ${width}px`).toBeLessThan(1);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(width);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
  }
  await footer.getByRole('link', { name: 'Contact' }).click();
  await expect(page).toHaveURL(/\/contact$/);
  await footer.getByRole('link', { name: 'Code of Conduct' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Code of Conduct');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await expect(links).toHaveText(['FAQ', 'Code of Conduct', 'Privacy', 'Terms', 'Contact']);
});

test('footer and social links use the public destinations and verified profiles', async ({ page }) => {
  await page.goto('/');
  const footer = page.getByRole('navigation', { name: 'Footer navigation' });
  for (const [label, path] of [['FAQ', '/faq'], ['Code of Conduct', '/code-of-conduct'], ['Privacy', '/privacy'], ['Terms', '/terms'], ['Contact', '/contact']]) {
    await footer.getByRole('link', { name: label, exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === path);
  }
  await expect(page.getByRole('link', { name: 'nikusi099@gmail.com' })).toHaveAttribute('href', 'mailto:nikusi099@gmail.com');
  await page.goto('/about');
  const socialLinks: ReadonlyArray<readonly [string, string]> = [
    ['Instagram', 'https://www.instagram.com/nitishdotdev'],
    ['LinkedIn', 'https://www.linkedin.com/in/nitishdotdev'],
    ['GitHub', 'https://github.com/nitishdotdev'],
  ];
  for (const [label, url] of socialLinks) {
    const link = page.getByRole('link', { name: label, exact: true });
    await expect(link).toHaveAttribute('href', url);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
  const credit = page.getByRole('contentinfo').getByRole('link', { name: 'nitishdotdev', exact: true });
  await expect(credit).toHaveAttribute('href', 'https://www.instagram.com/nitishdotdev');
  await expect(credit).toHaveAttribute('target', '_blank');
  await expect(credit).toHaveAttribute('rel', 'noopener noreferrer');

  await page.goto('/');
  await expect(page.locator('#faq summary')).toHaveText([
    'What is CampusBus?',
    'How do I track my campus bus?',
    'Who can use CampusBus?',
    'How accurate is the live bus location and ETA?',
    'How do I receive updates about bus delays or emergencies?',
    'Can my college use CampusBus?',
    'How can I report an issue or suggest a feature?',
  ]);
  await expect(page.locator('#faq').getByRole('link', { name: 'Contact Us', exact: true })).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Footer navigation' }).getByRole('link', { name: 'Contact', exact: true }).click();
  await expect(page).toHaveURL(/\/contact$/);
});

test('dedicated FAQ expands the homepage questions and exposes keyboard-operable answers', async ({ page }) => {
  await page.goto('/');
  const homeQuestions = page.locator('#faq summary');
  await expect(homeQuestions).toHaveCount(7);
  const questions = await homeQuestions.allTextContents();
  await expect(page.locator('#faq').getByRole('link', { name: 'Visit the FAQ page', exact: true })).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Footer navigation' }).getByRole('link', { name: 'FAQ', exact: true }).click();
  await expect(page).toHaveURL(/\/faq$/);
  const question = page.locator('summary').filter({ hasText: 'How do I track my campus bus?' });
  await expect(page.locator('main summary')).toHaveText([
    ...questions,
    'How does CampusBus work?',
    'How does live GPS tracking work?',
    'How do drivers share their location?',
    'How are estimated arrival times calculated?',
    'How do colleges manage buses and routes?',
    'Can CampusBus support multiple colleges?',
    'How does CampusBus protect student information?',
    'Can students access another college’s transport data?',
    'What happens when a driver’s internet connection fails?',
    'What happens when GPS information becomes outdated?',
    'How can a college register or request access?',
    'What if my college is not listed?',
    'Why is my bus not showing live?',
    'Can I try CampusBus without signing up?',
    'How can I spend less time waiting for my college bus?',
    'Does CampusBus work on mobile devices?',
  ]);
  const answer = page.locator('main details').filter({ has: question }).locator('p');
  await expect(answer).toBeHidden();
  await question.press('Enter');
  await expect(answer).toContainText('select your bus or route');
  await expect(answer).toBeVisible();
  await question.press('Enter');
  await expect(answer).toBeHidden();
  await page.getByRole('main').getByRole('link', { name: 'Contact CampusBus' }).click();
  await expect(page).toHaveURL(/\/contact$/);
});

test('conduct rules can be reached from the terms and lead to the supported reporting channel', async ({ page }) => {
  await page.goto('/terms');
  const main = page.getByRole('main');
  await main.getByRole('link', { name: 'Code of Conduct' }).click();
  await expect(main.getByRole('heading', { name: 'Use bus locations responsibly' })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Report problems' })).toBeVisible();
  await main.getByRole('link', { name: 'contact CampusBus' }).click();
  await expect(page).toHaveURL(/\/contact$/);
});

test('public browsing loads no optional analytics or tracking cookies', async ({ page, context, baseURL }) => {
  if (!baseURL) throw new Error('The public privacy test requires the isolated web origin.');
  const requests = new Set<string>();
  const expectedOrigin = new URL(baseURL).origin;
  context.on('request', (request) => requests.add(request.url()));
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Footer navigation' }).getByRole('link', { name: 'Privacy' }).click();
  await expect(page.getByRole('heading', { name: 'Cookies and browser storage' })).toBeVisible();
  await expect(page.getByText('CampusBus does not use third-party analytics trackers, session recordings or advertising trackers.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Operational diagnostics' })).toBeVisible();
  const urls = [...requests].map((url) => new URL(url));
  expect(urls.filter((url) => url.origin !== expectedOrigin).map((url) => url.host)).toEqual([]);
  expect(urls.filter((url) => url.pathname.startsWith('/_vercel/')).map((url) => url.pathname)).toEqual([]);
  expect(await context.cookies()).toEqual([]);
});

test('signed-in client diagnostics send only the route area and keep the required session cookie', async ({ page, context }) => {
  await page.goto('/signin?role=student');
  await page.getByLabel('Email').fill('student@campusbus.test');
  await page.getByLabel('Password').fill('demo-password-change-me');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/student$/);
  const cookies = await context.cookies();
  expect(cookies.map(({ name, httpOnly, sameSite }) => ({ name, httpOnly, sameSite })))
    .toEqual([{ name: 'cb_session', httpOnly: true, sameSite: 'Strict' }]);

  await page.goto('/student/routes/1?synthetic-search=redacted');
  await expect(page.locator('#route-title')).toBeVisible();
  const diagnostic = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/client-events' && response.request().method() === 'POST'
  );
  await page.evaluate(() => {
    window.dispatchEvent(new ErrorEvent('error', { error: new TypeError('synthetic diagnostic message') }));
  });
  const response = await diagnostic;
  expect(response.status()).toBe(204);
  expect(response.request().postDataJSON()).toEqual({
    kind: 'client_error',
    route: '/student',
    errorName: 'TypeError',
    revision: 'unknown'
  });
});
