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
  await writeFile(join(dir, 'index.html'), '<html><head><meta property="og:image" content="/campusbus-social.png" /></head></html>');
  await writeFile(join(dir, 'robots.txt'), 'User-agent: *\nDisallow:\n');
  const config = loadConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/x',
    COOKIE_SECURE: 'true',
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
      expect(landing).toContain(`content="${origin}/campusbus-social.png"`);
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
