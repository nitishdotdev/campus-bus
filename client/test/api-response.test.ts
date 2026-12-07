import { afterEach, expect, it, vi } from 'vitest';
import { api, SESSION_EXPIRED, setCsrfToken } from '../src/lib/api';

afterEach(() => { setCsrfToken(null); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('returns a JSON record while distinguishing explicit empty success', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ buses: [] })).mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  await expect(api('GET', '/api/buses')).resolves.toEqual({ buses: [] });
  await expect(api('POST', '/api/auth/logout')).resolves.toBeUndefined();
});

it.each(['<html>Starting</html>', '', 'null', '42'])('never treats a non-record success body as confirmation: %s', async (body) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body)));
  await expect(api('POST', '/api/example')).rejects.toMatchObject({ code: 'INVALID_RESPONSE', message: expect.stringContaining('could not confirm') });
});

it('reports an upstream outage separately from a successful empty response', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Temporarily unavailable', { status: 503 })));
  await expect(api('GET', '/api/buses')).rejects.toMatchObject({ status: 503, code: 'BACKEND_UNAVAILABLE' });
});

it('caps pending requests without resubmitting a mutation', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn((_path, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  }));
  vi.stubGlobal('fetch', fetch);
  const assertion = expect(api('PUT', '/api/preferences', {})).rejects.toMatchObject({ code: 'TIMEOUT', message: expect.stringContaining('not confirmed') });
  await vi.runAllTimersAsync();
  await assertion;
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('cancellation by the caller is not reported as an outage', async () => {
  const controller = new AbortController();
  controller.abort();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('Abort', 'AbortError')));
  await expect(api('GET', '/api/buses', undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
});

it('clears only the session for which a confirmed expiry response was received', async () => {
  const window = new EventTarget();
  const expired = vi.fn();
  window.addEventListener(SESSION_EXPIRED, expired);
  vi.stubGlobal('window', window);
  let respond!: (response: Response) => void;
  vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise<Response>((resolve) => { respond = resolve; })));
  const unavailable = () => Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } }, { status: 401 });
  setCsrfToken('fixture-previous-session');
  const earlier = api('GET', '/api/profile');
  setCsrfToken('fixture-current-session');
  respond(unavailable());
  await expect(earlier).rejects.toMatchObject({ status: 401 });
  expect(expired).not.toHaveBeenCalled();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(unavailable()));
  await expect(api('GET', '/api/profile')).rejects.toMatchObject({ status: 401 });
  expect(expired).toHaveBeenCalledTimes(1);
});
