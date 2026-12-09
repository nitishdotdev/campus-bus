import { expect, test } from './support/test';
import { accessibilityScan } from './support/accessibility';

const pages = [
  ['/how-it-works', 'Your campus journey, simplified.', 'How It Works | CampusBus'],
  ['/about', 'About CampusBus', 'About CampusBus'],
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
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `https://ccampusbus.vercel.app${path}`);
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
    await expect(page).toHaveURL(/\/#features$/);
    await expect(page.locator('#features')).toBeFocused();
  });
}

test('footer and social links use the public destinations and verified profiles', async ({ page }) => {
  await page.goto('/');
  const footer = page.getByRole('navigation', { name: 'Footer navigation' });
  for (const [label, path] of [['Privacy', '/privacy'], ['Terms', '/terms'], ['Contact', '/contact']]) {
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
  await page.getByRole('link', { name: 'Contact Us' }).click();
  await expect(page).toHaveURL(/\/contact$/);
});
