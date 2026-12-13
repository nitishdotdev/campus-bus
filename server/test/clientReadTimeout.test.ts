import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UPSTREAM_TIMEOUT_MS } from '../../client/api/proxy.js';
import { api, ApiError } from '../../client/src/lib/api';
import {
  currentReadTimeoutMs,
  isReadTimeout,
  overrideReadTimeoutForTests,
  PROXY_UPSTREAM_BUDGET_MS,
  readSignal,
  READ_TIMEOUT_MS
} from '../../client/src/lib/requestTimeout';

// Scale: 1 real second = 10 ms. The real budget is 65 s, so the scaled budget is 650 ms.
// A 30 s request (longer than the old 20 s limit, shorter than the 50 s proxy budget) is 300 ms here.
const SCALED_BUDGET = 650;

type Stub = (url: string, init: RequestInit) => Promise<Response>;

/** A fetch that answers after `ms`, and rejects with the signal's reason if the request is aborted first. */
function answerAfter(ms: number, respond: () => Response): Stub {
  return (_url, init) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(respond()), ms);
      init.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      });
    });
}

const ok = () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });

let calls: Array<{ url: string; init: RequestInit }>;

function stubFetch(stub: Stub) {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return stub(url, init);
  });
}

beforeEach(() => {
  overrideReadTimeoutForTests(SCALED_BUDGET);
});

afterEach(() => {
  overrideReadTimeoutForTests(null);
  vi.unstubAllGlobals();
});

describe('timeout hierarchy', () => {
  it('keeps the browser budget longer than the proxy budget, which is itself inside the function limit', () => {
    expect(READ_TIMEOUT_MS).toBe(65_000);
    expect(PROXY_UPSTREAM_BUDGET_MS).toBe(DEFAULT_UPSTREAM_TIMEOUT_MS);
    expect(READ_TIMEOUT_MS).toBeGreaterThan(PROXY_UPSTREAM_BUDGET_MS);
    expect(PROXY_UPSTREAM_BUDGET_MS).toBeLessThan(60_000);
  });

  it('uses the scaled budget only while a test has overridden it', () => {
    expect(currentReadTimeoutMs()).toBe(SCALED_BUDGET);
    overrideReadTimeoutForTests(null);
    expect(currentReadTimeoutMs()).toBe(READ_TIMEOUT_MS);
  });
});

describe('read signal', () => {
  it('aborts once the budget elapses, reported as a timeout', async () => {
    const signal = readSignal(undefined, 30);
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    expect(isReadTimeout(signal.reason)).toBe(true);
  });

  it('propagates a caller cancellation, which is not reported as a timeout', () => {
    const caller = new AbortController();
    const signal = readSignal(caller.signal, 10_000);
    caller.abort();
    expect(signal.aborted).toBe(true);
    expect(isReadTimeout(signal.reason, caller.signal)).toBe(false);
  });
});

describe('api() reads', () => {
  it('succeeds for a read that takes longer than the old 20 s limit but less than the proxy budget', async () => {
    // Real: 30 s. Scaled: 300 ms, inside the 650 ms scaled budget.
    stubFetch(answerAfter(300, ok));
    await expect(api('GET', '/api/auth/me')).resolves.toEqual({ ok: true });
    expect(calls[0]!.init.signal).toBeDefined();
  });

  it('times out a read that exceeds the browser budget, with a TIMEOUT code', async () => {
    // Real: 70 s. Scaled: 700 ms, past the 650 ms budget.
    stubFetch(answerAfter(700, ok));
    const err = await api('GET', '/api/driver/assignment').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('TIMEOUT');
  });

  it('does not bound a write, so a slow write is neither aborted nor retried', async () => {
    stubFetch(answerAfter(700, ok));
    await expect(api('POST', '/api/driver/trips', {})).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.signal).toBeUndefined();
  });

  it('reports a network failure as NETWORK, not TIMEOUT', async () => {
    stubFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    const err = (await api('GET', '/api/x').catch((e: unknown) => e)) as ApiError;
    expect(err.code).toBe('NETWORK');
  });

  it('reports a bare 503 from the proxy as BACKEND_UNAVAILABLE', async () => {
    stubFetch(async () => new Response('', { status: 503 }));
    const err = (await api('GET', '/api/x').catch((e: unknown) => e)) as ApiError;
    expect(err.code).toBe('BACKEND_UNAVAILABLE');
  });

  it('keeps the server error code for an authentication failure', async () => {
    stubFetch(async () => new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } }), { status: 401, headers: { 'content-type': 'application/json' } }));
    const err = (await api('GET', '/api/auth/me').catch((e: unknown) => e)) as ApiError;
    expect(err.status).toBe(401);
    expect(err.code).toBe('UNAUTHENTICATED');
  });

  it('does not treat a caller cancellation as a timeout', async () => {
    const caller = new AbortController();
    stubFetch(answerAfter(700, ok));
    const pending = api('GET', '/api/x', undefined, caller.signal).catch((e: unknown) => e);
    caller.abort();
    const err = (await pending) as Error;
    expect(err.name).toBe('AbortError');
    expect(err).not.toBeInstanceOf(ApiError);
  });
});

describe('older browsers without newer AbortSignal methods', () => {
  function hideStaticMethod(name: 'any' | 'timeout') {
    const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, name);
    Object.defineProperty(AbortSignal, name, { configurable: true, value: undefined });
    return () => {
      if (descriptor) Object.defineProperty(AbortSignal, name, descriptor);
      else Reflect.deleteProperty(AbortSignal, name);
    };
  }

  it('reaches the college directory even without AbortSignal.any', async () => {
    stubFetch(async () => ok());
    const restore = hideStaticMethod('any');
    try {
      const caller = new AbortController();
      await expect(api('GET', '/api/auth/student-colleges?q=', undefined, caller.signal)).resolves.toEqual({ ok: true });
      expect(calls).toHaveLength(1);
    } finally { restore(); }
  });

  it('preserves the read budget when AbortSignal.timeout is missing', async () => {
    const restore = hideStaticMethod('timeout');
    try {
      const signal = readSignal(undefined, 20);
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      expect(isReadTimeout(signal.reason)).toBe(true);
    } finally { restore(); }
  });

  it('propagates parent cancellation when both methods are missing', () => {
    const restoreAny = hideStaticMethod('any');
    const restoreTimeout = hideStaticMethod('timeout');
    try {
      const caller = new AbortController();
      const signal = readSignal(caller.signal);
      caller.abort();
      expect(signal.aborted).toBe(true);
      expect(isReadTimeout(signal.reason, caller.signal)).toBe(false);
      expect(readSignal(caller.signal).aborted).toBe(true);
    } finally { restoreTimeout(); restoreAny(); }
  });
});
