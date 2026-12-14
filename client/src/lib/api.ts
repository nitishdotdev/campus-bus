// Thin fetch wrapper. Same-origin requests carry the HttpOnly session cookie;
// state-changing requests echo the CSRF token that the server issued at sign-in.
import { isReadTimeout, readSignal, releaseReadSignal } from './requestTimeout';

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError || (err instanceof ApiError && (err.status === 0 || err.code === 'BACKEND_UNAVAILABLE'));
}

export const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || undefined;
const BASE = import.meta.env.VITE_API_BASE_URL || '';

/**
 * Handles API calls in place of the network. The public demo installs one while a /demo page is mounted,
 * so its dashboards run against synthetic in-browser data. It is cleared on unmount and is never installed
 * on the real sign-in, sign-up or production dashboard routes.
 */
export type DemoTransport = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) => Promise<unknown>;
let demoTransport: DemoTransport | null = null;
let pauseProductionLive: (() => void) | undefined;

// The realtime module stays lazy. If it has loaded, pause its connections on entering a demo.
export function registerProductionLivePause(pause: () => void): void {
  pauseProductionLive = pause;
}

export function pauseProductionLiveForDemo(): void {
  pauseProductionLive?.();
}

export function setDemoTransport(transport: DemoTransport | null): void {
  demoTransport = transport;
}

// Guard the route even before mount and while leaving. A missing or stale
// simulated transport must never cause a demo request to fall through to fetch.
export function isDemoPath(pathname = typeof window === 'undefined' ? '' : window.location.pathname): boolean {
  return /^\/demo(?:\/|$)/i.test(pathname);
}

export function isDemoTransportActive(): boolean {
  return isDemoPath();
}

export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  if (isDemoPath()) {
    if (!demoTransport) throw new ApiError(503, 'DEMO_UNAVAILABLE', 'The demo is not ready. Start a new demo to continue.');
    return demoTransport(method, path, body) as Promise<T>;
  }
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  let res: Response;
  let text: string;
  let requestSignal: AbortSignal | undefined;
  try {
    requestSignal = method === 'GET' ? readSignal(signal) : signal;
    res = await fetch(`${BASE}${path}`, {
      method,
      credentials: 'same-origin',
      ...(path === '/api/analytics-campaign' || path === '/api/analytics-consent'
        ? { referrerPolicy: 'no-referrer' as const } : {}),
      signal: requestSignal,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    text = await res.text();
  } catch (err) {
    // The caller cancelled on purpose: pass the AbortError through so it is not shown as a connection problem.
    if (signal?.aborted && signal.reason?.name !== 'TimeoutError') throw err;
    if (signal?.reason?.name === 'TimeoutError' || isReadTimeout(err, signal)) {
      throw new ApiError(0, 'TIMEOUT', 'The request took too long. Check your connection and try again.');
    }
    // Fetch can fail while the browser is online (for example, DNS or a connection reset).
    const message = typeof navigator !== 'undefined' && navigator.onLine === false
      ? 'You are offline. Reconnect and try again.'
      : 'Could not reach CampusBus. Try again.';
    throw new ApiError(0, 'NETWORK', message);
  } finally {
    // Only dispose the one-shot read signal created by this request.
    if (method === 'GET') releaseReadSignal(requestSignal);
  }

  let data: { error?: { code?: string; message?: string; details?: unknown } } & Record<string, unknown> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }
  if ([502, 503, 504].includes(res.status) && !data.error?.code) {
    throw new ApiError(res.status, 'BACKEND_UNAVAILABLE', 'CampusBus is temporarily unavailable. Try again shortly.');
  }
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data.error?.code ?? `HTTP_${res.status}`,
      data.error?.message ?? (res.status === 429 ? 'Too many requests. Wait a moment before trying again.'
        : res.status === 401 ? 'Sign in again to continue.'
        : res.status === 403 ? 'You do not have permission for this action.'
        : 'Something went wrong. Please try again.'),
      data.error?.details
    );
  }
  return data as T;
}
