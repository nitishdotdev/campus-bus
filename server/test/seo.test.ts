import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { Db } from '../src/db.js';
import type { LiveHub } from '../src/realtime/hub.js';

const origin = 'https://transit.example';

it.each([true, false])('serves domain-aware metadata only when configured (%s)', async (configured) => {
  const dir = await mkdtemp(join(tmpdir(), 'campusbus-seo-'));
  await writeFile(join(dir, 'index.html'), '<html><head><meta property="og:image" content="/brand/social-preview.png" /></head></html>');
  await writeFile(join(dir, 'robots.txt'), 'User-agent: *\nDisallow:\n');
  const config = loadConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/x',
    COOKIE_SECURE: 'true',
    API_PROXY_SECRET: 'p'.repeat(40), PLATFORM_MFA_KEY: Buffer.alloc(32, 7).toString('base64'), 
    SERVE_CLIENT: 'true',
    APP_ORIGINS: origin,
    PUBLIC_SITE_ORIGIN: configured ? origin : undefined
  });
  const server = createServer(createApp({ config, db: {} as Db, hub: {} as LiveHub, clientDir: dir }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const landing = await (await fetch(base + '/', { headers: { Host: 'untrusted.example' } })).text();
    const sitemap = await fetch(base + '/sitemap.xml');
    const robots = await (await fetch(base + '/robots.txt')).text();

    if (configured) {
      expect(landing).toContain(`rel="canonical" href="${origin}/"`);
      expect(landing).toContain(`content="${origin}/brand/social-preview.png"`);
      expect(sitemap.status).toBe(200);
      expect(await sitemap.text()).toContain(`<url><loc>${origin}/</loc></url></urlset>`);
      expect(robots).toContain(`Sitemap: ${origin}/sitemap.xml`);
    } else {
      expect(landing).not.toContain('rel="canonical"');
      expect(sitemap.status).toBe(404);
      expect(robots).not.toContain('Sitemap:');
    }

    for (const path of ['/student', '/index.html']) {
      const response = await fetch(base + path);
      expect(response.headers.get('X-Robots-Tag')).toBe('noindex');
      expect(await response.text()).not.toContain('rel="canonical"');
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

it('serves public builds at clean URLs and a private shell on dashboard routes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'campusbus-public-seo-'));
  const buildOrigin = 'https://mycampusbus.vercel.app';
  await writeFile(join(dir, 'index.html'), `<link data-campusbus-meta rel="canonical" href="${buildOrigin}/" />`);
  await writeFile(join(dir, 'about.html'), `<title>About CampusBus</title><link data-campusbus-meta rel="canonical" href="${buildOrigin}/about" />`);
  for (const page of ['faq', 'code-of-conduct']) {
    await writeFile(join(dir, page + '.html'), '<link rel="canonical" href="' + buildOrigin + '/' + page + '" />');
  }
  await writeFile(join(dir, 'app.html'), '<meta name="robots" content="noindex" />');
  await writeFile(join(dir, 'sitemap.xml'), `<urlset><url><loc>${buildOrigin}/</loc></url></urlset>`);
  const config = loadConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/x',
    COOKIE_SECURE: 'true',
    API_PROXY_SECRET: 'p'.repeat(40), PLATFORM_MFA_KEY: Buffer.alloc(32, 7).toString('base64'), 
    SERVE_CLIENT: 'true',
    APP_ORIGINS: origin,
    PUBLIC_SITE_ORIGIN: origin
  });
  const server = createServer(createApp({ config, db: {} as Db, hub: {} as LiveHub, clientDir: dir }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const about = await fetch(base + '/about');
    expect(about.status).toBe(200);
    expect(about.headers.get('X-Robots-Tag')).toBeNull();
    expect(await about.text()).toContain(`href="${origin}/about"`);
    const sitemap = await fetch(base + '/sitemap.xml');
    const sitemapText = await sitemap.text();
    expect(sitemapText).toContain('<loc>' + origin + '/about</loc>');
    for (const page of ['faq', 'code-of-conduct']) {
      const response = await fetch(base + '/' + page);
      expect(response.status).toBe(200);
      expect(response.headers.get('X-Robots-Tag')).toBeNull();
      expect(await response.text()).toContain('href="' + origin + '/' + page + '"');
      expect(sitemapText).toContain('<loc>' + origin + '/' + page + '</loc>');
      expect((await fetch(base + '/' + page + '.html')).headers.get('X-Robots-Tag')).toBe('noindex');
    }
    const dashboard = await fetch(base + '/student');
    expect(dashboard.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(await dashboard.text()).not.toContain('canonical');
    expect((await fetch(base + '/about.html')).headers.get('X-Robots-Tag')).toBe('noindex');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});
