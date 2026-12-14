#!/usr/bin/env node
// Static SEO audit of the built client. Run after `npm run build`:
//   node scripts/seo-audit.mjs [distDir]   (default: client/dist)
// Checks only the build output; it does not start a server or a browser.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const preview = process.argv.includes('--preview');
const dist = path.resolve(process.argv.slice(2).find(arg => arg !== '--preview') ?? 'client/dist');
const key = JSON.parse(readFileSync(new URL('../client/indexnow.json', import.meta.url), 'utf8')).key;
const googleVerificationName = /<meta\b[^>]*\bname=["']google-site-verification["'][^>]*>/gi;
const googleVerification = '<meta name="google-site-verification" content="56XIlLfXD0IZ2FJd1B_2Cgu5cxth95HndgFNBCx83YY" />';
if (preview) {
  const staticFallbacks = new Set(['404.html', 'offline.html']);
  for (const file of readdirSync(dist).filter(file => file.endsWith('.html'))) {
    const html = readFileSync(path.join(dist, file), 'utf8');
    assert.doesNotMatch(html, googleVerificationName, file);
    if (staticFallbacks.has(file)) {
      assert.match(html, /name="robots" content="noindex"/, file);
      continue;
    }
    assert.match(html, /name="robots" content="noindex, nofollow"/, file);
    if (file !== 'app.html') assert.match(html, /<div id="root">[\s\S]*?<main[\s>][\s\S]*?<h1[\s>]/, file);
  }
  assert.match(readFileSync(path.join(dist, 'robots.txt'), 'utf8'), /^User-agent: \*\nDisallow: \/\n$/);
  for (const file of ['sitemap.xml', 'llms.txt', key + '.txt', '.well-known/security.txt']) {
    assert.ok(!existsSync(path.join(dist, file)), 'Preview leaked ' + file);
  }
  console.log('SEO preview audit passed.');
  process.exit(0);
}
const failures = [];
const fail = (message) => failures.push(message);
const read = (file) => readFileSync(path.join(dist, file), 'utf8');

if (!existsSync(path.join(dist, 'sitemap.xml'))) {
  console.error(`No sitemap.xml in ${dist}. Run the client build first.`);
  process.exit(1);
}

// Verify the literal tag is shipped in the initial homepage head only.
for (const file of readdirSync(dist).filter(file => file.endsWith('.html'))) {
  const html = read(file);
  const tags = html.match(googleVerificationName) ?? [];
  if (file === 'index.html') {
    if (tags.length !== 1 || tags[0] !== googleVerification ||
        !/<head>[\s\S]*?<\/head>/i.exec(html)?.[0].includes(googleVerification)) fail('Homepage Google verification tag missing or changed');
  } else if (tags.length) fail('Google verification tag is homepage-only: ' + file);
}

// Sitemap URLs must resolve to built pages whose canonical, title and description agree with them.
const sitemap = read('sitemap.xml');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
if (locs.length === 0) fail('sitemap.xml contains no URLs');
if (new Set(locs).size !== locs.length) fail('sitemap.xml contains duplicate URLs');
const titleOwners = new Map();
const origin = 'https://mycampusbus.vercel.app';
const linked = new Map();
// FAQ answers are React text nodes, not HTML. Decode only their escaped text.
function decodeText(text) {
  return text.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (_entity, name) =>
      ({ amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'", '#39': "'" })[name]);
}
for (const loc of locs) {
  const url = new URL(loc);
  if (url.origin !== origin || url.search || url.hash) fail(`noncanonical sitemap URL: ${loc}`);
  const file = url.pathname === '/' ? 'index.html' : `${url.pathname.slice(1)}.html`;
  if (!existsSync(path.join(dist, file))) {
    fail(`sitemap URL has no built page: ${loc}`);
    continue;
  }
  const html = read(file);
  const body = html.split('<div id="root">')[1] ?? '';
  if (!/<main[\s>][\s\S]*?<h1[\s>]/.test(body)) fail(`missing prerendered body: ${loc}`);
  linked.set(url.pathname, [...body.matchAll(/<a[^>]+href="(\/[^"#?]*)"/g)].map(match => match[1]));
  for (const tag of ['og:title', 'og:description', 'og:url', 'og:image', 'twitter:card', 'twitter:image']) {
    if (!html.includes(`="${tag}" content="`)) fail(`missing social metadata ${tag}: ${loc}`);
  }
  if (!html.includes(`property="og:url" content="${loc}"`)) fail(`Open Graph URL mismatch: ${loc}`);
  const canonical = html.match(/<link data-campusbus-meta rel="canonical" href="([^"]+)"/)?.[1];
  if (canonical !== loc) fail(`canonical (${canonical ?? 'missing'}) does not match sitemap URL ${loc}`);
  const title = html.match(/<title data-campusbus-meta>([^<]+)<\/title>/)?.[1];
  if (!title) fail(`missing title: ${loc}`);
  else if (titleOwners.has(title)) fail(`duplicate title on ${loc} and ${titleOwners.get(title)}`);
  else titleOwners.set(title, loc);
  if (!/name="description" content="[^"]+"/.test(html)) fail(`missing meta description: ${loc}`);
  for (const [, directives] of html.matchAll(/<meta\b[^>]*\bname="(?:robots|googlebot|bingbot)"[^>]*\bcontent="([^"]+)"/gi)) {
    if (directives.split(/[\s,]+/).some(token => /^(?:none|noindex|nofollow)$/i.test(token))) {
      fail(`public page restricts indexing or following: ${loc}`);
    }
  }
  const jsonLd = [...html.matchAll(/<script data-campusbus-meta type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  if (jsonLd.length !== 1) fail(`expected one JSON-LD graph: ${loc}`);
  for (const [, json] of jsonLd) {
    try {
      const graph = JSON.parse(json)['@graph'];
      if (!graph?.some(node => node.url === loc)) fail(`missing canonical JSON-LD page: ${loc}`);
      if (url.pathname === '/') {
        const owner = graph?.find(node => node['@type'] === 'Organization' && node['@id'] === `${origin}/#organization`);
        const logo = graph?.find(node => node['@type'] === 'ImageObject' && node['@id'] === owner?.logo?.['@id']);
        const website = graph?.find(node => node['@type'] === 'WebSite');
        if (!owner || website?.publisher?.['@id'] !== owner['@id'] ||
            logo?.url !== `${origin}/brand/campusbus-logo.png` || logo?.contentUrl !== logo.url ||
            logo?.encodingFormat !== 'image/png' || logo?.width !== 512 || logo?.height !== 512) {
          fail(`missing or inconsistent publisher logo: ${loc}`);
        }
      }
      if (url.pathname === '/faq') {
        const answers = graph.find(node => node['@type'] === 'FAQPage')?.mainEntity
          .map(node => [node.name, node.acceptedAnswer.text]);
        const visible = [...body.matchAll(/<details><summary>([^<]*)<\/summary><p>([^<]*)<\/p><\/details>/g)]
          .map(([, question, answer]) => [decodeText(question), decodeText(answer)]);
        if (visible.length < 8 || JSON.stringify(visible) !== JSON.stringify(answers)) fail('FAQ body and JSON-LD differ');
      }
    } catch {
      fail(`invalid JSON-LD on ${loc}`);
    }
  }
}

const reached = new Set(['/']);
const queue = ['/'];
while (queue.length) {
  for (const target of linked.get(queue.shift()) ?? []) {
    if (linked.has(target) && !reached.has(target)) { reached.add(target); queue.push(target); }
  }
}
for (const target of linked.keys()) if (!reached.has(target)) fail('No internal link path from home to ' + target);

for (const [filename, size] of [
  ['brand/campusbus-logo.png', 512], ['apple-touch-icon.png', 180],
  ['favicon-16x16.png', 16], ['favicon-32x32.png', 32], ['icon-192x192.png', 192], ['icon-512x512.png', 512]
]) {
  const png = readFileSync(path.join(dist, filename));
  if (png.length < 24 || png.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
      png.readUInt32BE(16) !== size || png.readUInt32BE(20) !== size) fail(`Incorrect PNG type or size: ${filename}`);
}
const manifest = JSON.parse(read('manifest.webmanifest'));
for (const size of [192, 512]) {
  if (!manifest.icons?.some(icon => icon.src === `/icon-${size}x${size}.png` &&
      icon.sizes === `${size}x${size}` && icon.type === 'image/png' && icon.purpose === 'any')) fail(`Missing manifest icon ${size}px`);
}

const social = readFileSync(path.join(dist, 'brand/social-preview.png'));
if (social.toString('hex', 0, 8) !== '89504e470d0a1a0a' || social.readUInt32BE(16) !== 1200 || social.readUInt32BE(20) !== 630) {
  fail('Open Graph image is not a 1200 × 630 PNG');
}
if (!/^[a-f0-9]{32}$/.test(key) || read(key + '.txt') !== key) fail('Invalid IndexNow proof file');
const security = read('.well-known/security.txt');
if (!security.includes(`Contact: ${origin}/contact#security-reporting`) || !security.includes(`Canonical: ${origin}/.well-known/security.txt`)) fail('Invalid security.txt contact or canonical');
if (!/^Expires: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/m.test(security)) fail('Missing security.txt expiry');

// robots.txt: the wildcard group must not block public pages; known training crawlers must be disallowed.
if (!existsSync(path.join(dist, 'robots.txt'))) {
  fail('robots.txt is missing');
} else {
  const robots = read('robots.txt');
  if (!/^Sitemap: https:\/\/\S+\/sitemap\.xml$/m.test(robots)) fail('robots.txt has no Sitemap line');
  const groups = [];
  let current = null;
  for (const raw of robots.split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'user-agent') {
      if (!current || current.rules.length > 0) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value);
    } else if (key === 'disallow' && current) {
      current.rules.push(value);
    }
  }
  const wildcard = groups.find((group) => group.agents.includes('*'));
  if (!wildcard) fail('robots.txt has no wildcard group');
  for (const loc of locs) {
    const pathname = new URL(loc).pathname;
    for (const rule of wildcard?.rules ?? []) {
      if (rule && pathname.startsWith(rule)) fail(`robots.txt blocks public page ${pathname} with "Disallow: ${rule}"`);
    }
  }
  for (const agent of ['__usage_ai-training', 'GPTBot', 'ClaudeBot', 'Google-Extended']) {
    const group = groups.find((entry) => entry.agents.includes(agent));
    if (!group || !group.rules.includes('/')) fail(`training crawler ${agent} is not disallowed`);
  }
}

if (!existsSync(path.join(dist, 'llms.txt'))) fail('llms.txt is missing');
if (!existsSync(path.join(dist, 'app.html')) || !/name="robots" content="noindex"/.test(read('app.html'))) {
  fail('app.html (authenticated shell) must be marked noindex');
}

if (failures.length > 0) {
  console.error(`SEO audit failed with ${failures.length} problem(s):`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else {
  console.log(`SEO audit passed: ${locs.length} public URLs checked.`);
}
