import assert from 'node:assert/strict';

const site = 'https://mycampusbus.vercel.app';
const api = 'https://campus-bus-klef.onrender.com';
const sha = process.env.RELEASE_SHA;
const obsolete = ['ccampusbus', 'vercel', 'app'].join('.');
assert.match(sha ?? '', /^[0-9a-f]{40}$/);
const request = (origin, path, init = {}) => fetch(origin + path, {
  ...init, redirect: 'manual', signal: AbortSignal.timeout(30_000)
});
const publicPaths = ['/', '/about', '/how-it-works', '/faq', '/code-of-conduct', '/privacy', '/terms', '/contact'];

function tag(html, kind, attributes) {
  const matches = html.match(new RegExp('<' + kind + '\\b[^>]*>', 'gi')) ?? [];
  for (const match of matches) {
    const fields = Object.fromEntries(Array.from(
      match.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g),
      ([, key, double, single]) => [key.toLowerCase(), double ?? single]
    ));
    if (Object.entries(attributes).every(([key, value]) => fields[key] === value)) return fields;
  }
  return null;
}

for (const origin of [site, api]) {
  const response = await request(origin, '/api/ready');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-campusbus-revision'), sha);
}
const titles = new Set();
const descriptions = new Set();
for (const path of publicPaths) {
  const response = await request(site, path);
  assert.equal(response.status, 200, path);
  assert.doesNotMatch(response.headers.get('x-robots-tag') ?? '', /noindex/i, path);
  const html = await response.text();
  assert.equal(tag(html, 'meta', { name: 'campusbus-revision' })?.content, sha, path);
  assert.ok(!html.includes(obsolete), path);
  assert.equal(tag(html, 'link', { rel: 'canonical' })?.href, site + path, path);
  assert.equal(tag(html, 'meta', { property: 'og:url' })?.content, site + path, path);
  assert.doesNotMatch(tag(html, 'meta', { name: 'robots' })?.content ?? '', /noindex/i, path);
  const title = html.match(/<title\b[^>]*>([^<]+)<\/title>/i)?.[1]?.trim();
  const description = tag(html, 'meta', { name: 'description' })?.content?.trim();
  assert.ok(title, 'Missing HTML title: ' + path);
  assert.ok(description, 'Missing meta description: ' + path);
  assert.ok(!titles.has(title) && !descriptions.has(description), 'Duplicate metadata for ' + path);
  titles.add(title);
  descriptions.add(description);
  assert.ok(tag(html, 'meta', { property: 'og:title' })?.content, path);
  assert.ok(tag(html, 'meta', { property: 'og:description' })?.content, path);
  assert.equal(new URL(tag(html, 'meta', { property: 'og:image' })?.content).origin, site, path);
  assert.ok(tag(html, 'meta', { name: 'twitter:card' })?.content, path);
  const structured = Array.from(html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi), ([, body]) => JSON.parse(body));
  if (path === '/') {
    const organization = structured.find((entry) => entry?.['@type'] === 'Organization');
    assert.equal(organization?.['@context'], 'https://schema.org');
    assert.equal(organization?.name, 'CampusBus');
    assert.equal(organization?.url, site + '/');
    assert.equal(new URL(organization?.logo).origin, site);
  }
  if (path === '/faq' && !structured.some((entry) => entry?.['@type'] === 'FAQPage')) {
    console.log('INFO /faq has no FAQPage JSON-LD; current source emits Organization on the homepage only');
  }
  console.log('PASS public HTTP, metadata and indexing: ' + path);
}

const sitemap = await request(site, '/sitemap.xml');
assert.equal(sitemap.status, 200);
const urlList = Array.from((await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g), ([, url]) => url).sort();
assert.deepEqual(urlList, publicPaths.map((path) => site + path).sort());
const robots = await request(site, '/robots.txt');
assert.equal(robots.status, 200);
const robotsBody = await robots.text();
assert.ok(robotsBody.split(/\r?\n/).includes('Sitemap: ' + site + '/sitemap.xml'));
assert.ok(!robotsBody.includes(obsolete));
const missing = await request(site, '/campusbus-acceptance-missing-page');
assert.equal(missing.status, 404);
console.log('PASS sitemap, robots and genuine HTTP 404');

for (const path of ['/student', '/driver', '/admin', '/super-admin/dashboard']) {
  const response = await request(site, path);
  assert.equal(response.status, 200, path);
  assert.match(response.headers.get('x-robots-tag') ?? '', /noindex/i, path);
}
console.log('PASS private dashboard HTTP indexing policy');

const preflight = (origin) => request(api, '/socket.io/?EIO=4&transport=polling', {
  method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' }
});
const allowed = await preflight(site);
assert.equal(allowed.status, 204);
assert.equal(allowed.headers.get('access-control-allow-origin'), site);
const denied = await preflight('https://production-acceptance.invalid');
assert.equal(denied.headers.get('access-control-allow-origin'), null);
console.log('PASS browser CORS policy for canonical and unlisted origin (unauthenticated, read-only)');
