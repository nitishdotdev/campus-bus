import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const dist = new URL('../dist/', import.meta.url);
const origin = 'https://mycampusbus.vercel.app';
const sitemap = await readFile(new URL('sitemap.xml', dist), 'utf8');
const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, loc]) => new URL(loc));
assert.ok(urls.length >= 13, 'Public sitemap lost a required page');
const files = Object.fromEntries(urls.map(url => [
  url.pathname, url.pathname === '/' ? 'index.html' : url.pathname.slice(1) + '.html'
]));
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' };
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (pathname.startsWith('/api/')) {
    res.writeHead(401, { 'Content-Type': 'application/json' }).end('{}');
    return;
  }
  const file = files[pathname] ?? pathname.slice(1);
  if (!/^[a-z0-9._/-]+$/i.test(file) || file.includes('..')) {
    res.writeHead(404).end();
    return;
  }
  try {
    const data = await readFile(new URL(file, dist));
    res.writeHead(200, { 'Content-Type': types[file.split('.').at(-1)] ?? 'application/octet-stream' }).end(data);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const staticPage = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  for (const url of urls) {
    assert.equal(url.origin, origin);
    const response = await staticPage.goto(base + url.pathname);
    assert.equal(response?.status(), 200, url.pathname);
    await staticPage.locator('main h1').first().waitFor({ state: 'visible' });
    assert.equal(await staticPage.locator('link[rel="canonical"]').getAttribute('href'), url.href, url.pathname);
    assert.ok(await staticPage.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth),
      `Mobile document overflows on ${url.pathname}`);
  }
  await staticPage.goto(base + '/faq');
  await staticPage.getByRole('heading', { name: 'Frequently Asked Questions' }).waitFor({ state: 'visible' });
  await staticPage.getByText('Can CampusBus support multiple colleges?', { exact: true }).click();
  await staticPage.getByText(/Each college has its own buses, routes/).waitFor({ state: 'visible' });
  await staticPage.goto(base + '/features');
  await staticPage.getByRole('heading', { name: 'CampusBus features', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await staticPage.locator('link[rel="canonical"]').getAttribute('href'), 'https://mycampusbus.vercel.app/features');
  await staticPage.close();

  const page = await browser.newPage();
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  page.on('console', message => {
    if (/hydration|Minified React error/i.test(message.text())) failures.push(message.text());
  });
  await page.goto(base + '/');
  const demo = page.getByRole('button', { name: 'Advance demo bus' });
  await demo.click();
  await page.getByText('Main Gate', { exact: false }).filter({ visible: true }).first().waitFor();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Features' }).click();
  await page.waitForURL(base + '/features');
  await page.getByRole('link', { name: 'college transport management', exact: true }).click();
  await page.waitForURL(base + '/for-colleges');
  await page.getByRole('heading', { name: 'Run campus transport from one dashboard' }).waitFor({ state: 'visible' });
  await page.goto(base + '/faq');
  await page.getByText('How do I track my campus bus?', { exact: true }).press('Enter');
  await page.getByText(/select your bus or route/).waitFor({ state: 'visible' });
  await page.waitForFunction(() => globalThis.document.title === 'Frequently Asked Questions | CampusBus');
  assert.deepEqual(failures, []);
  console.log('Built SEO smoke passed: no-JS FAQ, hydration, demo interaction, navigation.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
