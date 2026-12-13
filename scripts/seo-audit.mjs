#!/usr/bin/env node
// Static SEO audit of the built client. Run after `npm run build`:
//   node scripts/seo-audit.mjs [distDir]   (default: client/dist)
// Checks only the build output; it does not start a server or a browser.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const dist = path.resolve(process.argv[2] ?? 'client/dist');
const failures = [];
const fail = (message) => failures.push(message);
const read = (file) => readFileSync(path.join(dist, file), 'utf8');

if (!existsSync(path.join(dist, 'sitemap.xml'))) {
  console.error(`No sitemap.xml in ${dist}. Run the client build first.`);
  process.exit(1);
}

// Sitemap URLs must resolve to built pages whose canonical, title and description agree with them.
const sitemap = read('sitemap.xml');
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
if (locs.length === 0) fail('sitemap.xml contains no URLs');
const titleOwners = new Map();
for (const loc of locs) {
  const url = new URL(loc);
  if (url.protocol !== 'https:') fail(`sitemap URL is not HTTPS: ${loc}`);
  const file = url.pathname === '/' ? 'index.html' : `${url.pathname.slice(1)}.html`;
  if (!existsSync(path.join(dist, file))) {
    fail(`sitemap URL has no built page: ${loc}`);
    continue;
  }
  const html = read(file);
  const canonical = html.match(/<link data-campusbus-meta rel="canonical" href="([^"]+)"/)?.[1];
  if (canonical !== loc) fail(`canonical (${canonical ?? 'missing'}) does not match sitemap URL ${loc}`);
  const title = html.match(/<title data-campusbus-meta>([^<]+)<\/title>/)?.[1];
  if (!title) fail(`missing title: ${loc}`);
  else if (titleOwners.has(title)) fail(`duplicate title on ${loc} and ${titleOwners.get(title)}`);
  else titleOwners.set(title, loc);
  if (!/name="description" content="[^"]+"/.test(html)) fail(`missing meta description: ${loc}`);
  if (/name="robots" content="noindex"/.test(html)) fail(`public page is marked noindex: ${loc}`);
  for (const [, json] of html.matchAll(/<script data-campusbus-meta type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      JSON.parse(json);
    } catch {
      fail(`invalid JSON-LD on ${loc}`);
    }
  }
}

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
  for (const agent of ['GPTBot', 'ClaudeBot', 'Google-Extended']) {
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
