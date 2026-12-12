import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = 'https://mycampusbus.vercel.app';
const revision = process.env.RELEASE_SHA;
assert.match(revision ?? '', /^[0-9a-f]{40}$/, 'Expected a full production release SHA');

const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const oldKey = 'campusbus-offline-verification-obsolete';
  const unrelatedKey = 'production-acceptance-unrelated';

  // Establish the origin without registering the app's service worker yet.
  assert.equal((await page.goto(origin + '/offline.html')).status(), 200);
  await page.evaluate(async (keys) => {
    for (const key of keys) await caches.open(key);
  }, [oldKey, unrelatedKey]);

  async function checkRevision() {
    const content = await page.locator('meta[name="campusbus-revision"]').getAttribute('content');
    assert.equal(content, revision);
    const ready = await context.request.get(origin + '/api/ready', { maxRedirects: 0 });
    assert.equal(ready.status(), 200);
    assert.equal(ready.headers()['x-campusbus-revision'], revision);
  }

  assert.equal((await page.goto(origin + '/')).status(), 200);
  await checkRevision();

  const manifestLink = await page.locator('link[rel="manifest"]').getAttribute('href');
  assert.ok(manifestLink);
  const manifestUrl = new URL(manifestLink, origin);
  assert.equal(manifestUrl.origin, origin);
  const manifestResponse = await context.request.get(manifestUrl.href, { maxRedirects: 0 });
  assert.equal(manifestResponse.status(), 200);
  const manifest = await manifestResponse.json();
  assert.equal(manifest.name, 'CampusBus');
  assert.equal(new URL(manifest.start_url, manifestUrl).href, origin + '/');
  assert.equal(new URL(manifest.scope, manifestUrl).href, origin + '/');
  assert.equal(manifest.display, 'standalone');
  for (const size of ['192x192', '512x512']) {
    const icon = manifest.icons.find(({ sizes, type }) => sizes === size && type === 'image/png');
    assert.ok(icon, 'Missing PNG icon: ' + size);
    const iconUrl = new URL(icon.src, manifestUrl);
    assert.equal(iconUrl.origin, origin);
    const result = await context.request.get(iconUrl.href, { maxRedirects: 0 });
    assert.equal(result.status(), 200);
    assert.match(result.headers()['content-type'], /^image\/png\b/);
  }
  console.log('PASS manifest metadata, scope, start URL and install icons');

  await page.waitForFunction(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration?.active?.state === 'activated';
  }, null, { timeout: 25_000 });
  await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  assert.equal(await page.evaluate(() => navigator.serviceWorker.controller.scriptURL), origin + '/sw.js');
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), origin + '/');

  // Visit protected shell and API while anonymous before going offline.
  assert.equal((await page.goto(origin + '/student')).status(), 200);
  assert.equal(await page.evaluate(async () => (await fetch('/api/auth/me')).status), 401);

  async function checkCacheContents() {
    const state = await page.evaluate(async (keys) => {
      const names = await caches.keys();
      const appCaches = names.filter((name) => name.startsWith('campusbus-offline-'));
      return {
        old: names.includes(keys[0]),
        unrelated: names.includes(keys[1]),
        appCaches,
        paths: (await Promise.all(appCaches.map(async (name) =>
          (await (await caches.open(name)).keys()).map((request) => new URL(request.url).pathname)
        ))).flat().sort()
      };
    }, [oldKey, unrelatedKey]);
    assert.equal(state.old, false);
    assert.equal(state.unrelated, true);
    assert.equal(state.appCaches.length, 1);
    assert.deepEqual(state.paths, ['/brand/campusbus-logo.svg', '/offline.html']);
  }
  await checkCacheContents();
  console.log('PASS worker registration, activation and versioned cache contents');

  await context.setOffline(true);
  try {
    for (const path of ['/faq', '/student']) {
      await page.goto(origin + path);
      await page.getByRole('heading', { name: 'CampusBus is offline' }).waitFor();
    }
    assert.equal(await page.evaluate(async () => {
      try { await fetch('/api/auth/me'); return false; } catch { return true; }
    }), true, 'A sensitive API response must not be served while offline');
    await checkCacheContents();
  } finally {
    await context.setOffline(false);
  }
  console.log('PASS offline public and dashboard navigation show fallback; API is not cached');

  assert.equal((await page.goto(origin + '/faq')).status(), 200);
  assert.equal(await page.locator('link[rel="canonical"]').getAttribute('href'), origin + '/faq');
  assert.equal(await page.getByRole('heading', { name: 'CampusBus is offline' }).count(), 0);
  await checkRevision();
  console.log('PASS online recovery and unchanged production revision ' + revision);
} finally {
  await browser.close();
}
