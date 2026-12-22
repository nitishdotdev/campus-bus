import { afterEach, expect, it, vi } from 'vitest';
import proxy from '../../client/api/proxy.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('fails before forwarding credentials when a preview inherits the production origin', async () => {
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubEnv('CAMPUSBUS_BACKEND_ORIGIN', 'https://campus-bus-klef.onrender.com');
  vi.stubEnv('API_PROXY_SECRET', 'x'.repeat(40));
  const upstream = vi.fn();
  vi.stubGlobal('fetch', upstream);
  const res = { statusCode: 0, setHeader: vi.fn(), end: vi.fn() };
  await proxy({ url: '/?__campusbus_path=auth/signup', method: 'POST', headers: {} }, res);
  expect(res.statusCode).toBe(503);
  expect(upstream).not.toHaveBeenCalled();
});

it('allows the isolated socket only on the four exact isolated preview aliases', async () => {
  const { readFile } = await import('node:fs/promises');
  type HostMatch = { type: string; value: string };
  type RoutePolicy = {
    has?: HostMatch[];
    missing?: HostMatch[];
    headers?: Record<string, string>;
  };
  const { routes } = JSON.parse(await readFile(new URL('../../client/vercel.json', import.meta.url), 'utf8')) as { routes: RoutePolicy[] };
  const cspFor = (host: string) => {
    const matches = ({ value }: HostMatch) => new RegExp(`^(?:${value})$`).test(host);
    return routes.filter((route) => route.headers?.['Content-Security-Policy']
      && (route.has ?? []).every(matches)
      && (route.missing ?? []).every((condition) => !matches(condition)))
      .map((route) => route.headers?.['Content-Security-Policy'] ?? '');
  };
  const previews = [
    'campus-bus-yjtp-git-release-campus-20ee91-nitishsolves-projects.vercel.app',
    'campus-bus-yjtp-git-integration-re-abab9c-nitishsolves-projects.vercel.app',
    'campus-bus-yjtp-git-feature-campus-ddbe58-nitishsolves-projects.vercel.app',
    'campus-bus-yjtp-git-review-gps-rel-4f37b8-nitishsolves-projects.vercel.app'
  ];
  const isolated = 'wss://campus-bus-isolated-release-preview.onrender.com';
  const production = 'wss://campus-bus-klef.onrender.com';
  for (const host of previews) {
    expect(cspFor(host)).toHaveLength(1);
    const release = host === previews[0];
    const candidate = 'wss://campusbus-pr92-ghaziabad.onrender.com';
    expect(cspFor(host)[0]).toContain(release ? candidate : isolated);
    expect(cspFor(host)[0]).not.toContain(release ? isolated : candidate);
    expect(cspFor(host)[0]).not.toContain(production);
  }
  for (const host of [
    'mycampusbus.vercel.app', 'unrelated.vercel.app', ...previews.map((preview) => `${preview}.invalid`),
    'campus-bus-yjtp-not-the-candidate-nitishsolves-projects.vercel.app'
  ]) {
    expect(cspFor(host)).toHaveLength(1);
    expect(cspFor(host)[0]).toContain(production);
    expect(cspFor(host)[0]).not.toContain(isolated);
    expect(cspFor(host)[0]).not.toContain('wss://campusbus-pr92-ghaziabad.onrender.com');
  }
});
