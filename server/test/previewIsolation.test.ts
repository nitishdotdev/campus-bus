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
