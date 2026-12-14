import { expect, test } from './support/test';

const brandSrc = '/brand/campusbus-logo.svg';
const searchLogo = '/brand/campusbus-logo.png';
const publicPages = ['/', '/about', '/how-it-works', '/faq', '/contact', '/privacy', '/terms', '/code-of-conduct',
  '/features', '/live-bus-tracking', '/for-students', '/for-drivers', '/for-colleges'];
const authPages = ['/choose-role', '/signup', '/signin?role=student', '/signin?role=driver', '/signin?role=admin',
  '/super-admin/login', '/account/email-link'];

test('public and account templates render the shared CampusBus mark', async ({ page }) => {
  for (const url of [...publicPages, ...authPages]) {
    await page.goto(url);
    const publicPage = publicPages.includes(url);
    const home = publicPage
      ? page.getByRole('banner').getByRole('link', { name: 'CampusBus', exact: true })
      : page.locator('.cb-auth-brand');
    await expect(home, url).toHaveAccessibleName('CampusBus');
    await expect(home).toHaveAttribute('href', '/');
    const logo = home.locator('img.cb-logo');
    await expect(logo).toHaveAttribute('src', brandSrc);
    await expect(logo).toHaveAttribute('alt', '');
    await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    if (publicPage) await expect(page.getByRole('contentinfo').locator('img.cb-logo')).toHaveAttribute('src', brandSrc);
  }

  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 820 });
    for (const path of ['/', '/signin?role=student']) {
      await page.goto(path);
      await expect(page.locator(path === '/' ? '.lp-header img.cb-logo' : '.cb-auth-brand img.cb-logo')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} at ${width}px`).toBeLessThanOrEqual(width);
    }
  }
});

test('browser, install and social assets are published as images', async ({ page, request }) => {
  await page.goto('/');
  for (const [url, mime] of [
    ['/favicon.svg?v=2', 'svg'], ['/favicon.ico', 'icon'], ['/favicon-16x16.png', 'png'],
    ['/favicon-32x32.png', 'png'], ['/apple-touch-icon.png', 'png'], ['/icon-192x192.png', 'png'],
    ['/icon-512x512.png', 'png'], [brandSrc, 'svg'], [searchLogo, 'png'], ['/brand/social-preview.png', 'png']
  ]) {
    const response = await request.get(url!);
    expect(response.status(), url).toBe(200);
    expect(response.headers()['content-type'], url).toMatch(new RegExp(mime!));
  }

  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/apple-touch-icon.png');
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  expect(manifest.icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ src: '/icon-192x192.png', sizes: '192x192' }),
    expect.objectContaining({ src: '/icon-512x512.png', sizes: '512x512' })
  ]));
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /\/brand\/social-preview\.png$/);
  await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute('content', /\/brand\/social-preview\.png$/);
  const structured = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent()) ?? '{}');
  const graph = structured['@graph'];
  const organization = graph.find((entry: { '@type': string }) => entry['@type'] === 'Organization');
  expect(organization).toMatchObject({ '@type': 'Organization', name: 'CampusBus', logo: { '@id': expect.any(String) } });
  const logo = graph.find((entry: { '@id': string }) => entry['@id'] === organization.logo['@id']);
  expect(logo).toMatchObject({ '@type': 'ImageObject', contentUrl: expect.stringContaining(searchLogo), encodingFormat: 'image/png', width: 512, height: 512 });

  for (const route of ['/404.html', '/offline.html']) {
    await page.goto(route);
    const logo = page.getByRole('main').locator('img');
    await expect(logo).toHaveAttribute('src', brandSrc);
    await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  }
});
