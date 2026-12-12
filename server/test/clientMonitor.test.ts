import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The reporter runs in the browser; stub the few globals it touches so its behaviour can be checked in Node.
describe('client error reporter', () => {
  let posted: Array<{ url: string; body: Record<string, unknown> }>;
  let respond: () => Promise<Response>;

  beforeEach(() => {
    vi.resetModules();
    posted = [];
    respond = async () => new Response(null, { status: 204 });
    vi.stubGlobal('window', { location: { pathname: '/driver/trips/4217' } });
    vi.stubGlobal('document', { querySelector: () => ({ getAttribute: () => '33b1104' }) });
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      posted.push({ url, body: JSON.parse(init.body) });
      return respond();
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the route area, error name and revision only', async () => {
    const { reportClientError } = await import('../../client/src/lib/clientMonitor');
    expect(reportClientError('client_error', 'TypeError', 100_000)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(posted[0]!.url).toBe('/api/client-events');
    expect(posted[0]!.body).toEqual({ kind: 'client_error', route: '/driver', errorName: 'TypeError', revision: '33b1104' });
    expect(Object.keys(posted[0]!.body).sort()).toEqual(['errorName', 'kind', 'revision', 'route']);
  });

  it('does not transmit an identifier on an unrecognized route', async () => {
    vi.stubGlobal('window', { location: { pathname: '/unknown/record-id' } });
    const { reportClientError } = await import('../../client/src/lib/clientMonitor');
    expect(reportClientError('client_error', 'TypeError', 100_000)).toBe(true);
    expect(posted[0]!.body.route).toBe('/other');
  });

  it('maps unknown names and non-Error values to "other", and never reads a message', async () => {
    const { errorNameOf } = await import('../../client/src/lib/clientMonitor');
    expect(errorNameOf(new TypeError('secret=abc'))).toBe('TypeError');
    expect(errorNameOf(new Error('x'))).toBe('Error');
    const unknown = new Error('x');
    unknown.name = 'SecurityError';
    expect(errorNameOf(unknown)).toBe('other');
    expect(errorNameOf('a string with a token')).toBe('other');
  });

  it('throttles repeats of the same kind within the interval, but not a different kind', async () => {
    const { reportClientError } = await import('../../client/src/lib/clientMonitor');
    expect(reportClientError('client_error', 'Error', 100_000)).toBe(true);
    expect(reportClientError('client_error', 'Error', 105_000)).toBe(false);
    expect(reportClientError('unhandled_rejection', 'Error', 105_000)).toBe(false);
  });

  it('does not stack a second report while one is in flight, and stops at the per-page cap', async () => {
    const { reportClientError } = await import('../../client/src/lib/clientMonitor');
    let release!: () => void;
    respond = () => new Promise((resolve) => { release = () => resolve(new Response(null, { status: 204 })); });
    expect(reportClientError('client_error', 'Error', 100_000)).toBe(true);
    expect(reportClientError('unhandled_rejection', 'Error', 100_000)).toBe(false);
    release();
    await new Promise((r) => setTimeout(r, 0));
    respond = async () => new Response(null, { status: 204 });
    let t = 200_000;
    let sent = 1;
    while (sent < 20) {
      t += 10_000;
      if (reportClientError('client_error', 'Error', t)) sent += 1;
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(reportClientError('client_error', 'Error', t + 10_000)).toBe(false);
  });
});
