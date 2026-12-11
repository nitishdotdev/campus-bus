import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The reporter runs in the browser; stub the few globals it touches so its throttling can be checked in Node.
// A fresh module per test keeps the module-level counters from leaking between cases.
describe('client error reporter', () => {
  let posted: Array<{ url: string; body: unknown }>;

  beforeEach(() => {
    vi.resetModules();
    posted = [];
    vi.stubGlobal('window', { location: { pathname: '/driver' } });
    vi.stubGlobal('document', { querySelector: () => ({ getAttribute: () => '33b1104' }) });
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      posted.push({ url, body: JSON.parse(init.body) });
      return new Response(null, { status: 204 });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the route and revision, not the query string', async () => {
    const { reportClientError } = await import('../../client/src/lib/clientMonitor');
    expect(reportClientError('client_error', 'boom', 100_000)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(posted[0]!.url).toBe('/api/client-events');
    expect(posted[0]!.body).toEqual({ kind: 'client_error', route: '/driver', message: 'boom', revision: '33b1104' });
  });

  it('throttles repeats of the same kind within the interval', async () => {
    const { reportClientError } = await import('../../client/src/lib/clientMonitor');
    expect(reportClientError('client_error', 'a', 100_000)).toBe(true);
    expect(reportClientError('client_error', 'b', 105_000)).toBe(false);
    expect(reportClientError('client_error', 'c', 111_000)).toBe(true);
  });

  it('does not throttle a different kind, and stops after the per-page cap', async () => {
    const { reportClientError } = await import('../../client/src/lib/clientMonitor');
    expect(reportClientError('client_error', 'a', 100_000)).toBe(true);
    expect(reportClientError('unhandled_rejection', 'b', 100_000)).toBe(true);
    let t = 200_000;
    let sent = 2;
    while (sent < 20) {
      t += 10_000;
      if (reportClientError('client_error', 'x', t)) sent += 1;
    }
    expect(reportClientError('client_error', 'over the cap', t + 10_000)).toBe(false);
  });
});
