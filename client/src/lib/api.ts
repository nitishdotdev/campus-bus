// The cookie stays HttpOnly. The CSRF token is kept in memory, never in storage.
let csrfToken: string | null = null;
export const SESSION_EXPIRED = 'campusbus:session-expired';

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
// Allow a cold backend to start, but never leave an action or its spinner pending indefinitely.
const REQUEST_TIMEOUT_MS = 60_000;

export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const sessionAtStart = csrfToken;
  if (method !== 'GET' && sessionAtStart) headers['X-CSRF-Token'] = sessionAtStart;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; cancel(); }, REQUEST_TIMEOUT_MS);
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${BASE}${path}`, {
      method, credentials: 'same-origin', signal: controller.signal, headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    text = await res.text();
  } catch {
    if (signal?.aborted) throw new DOMException('Request cancelled.', 'AbortError');
    const message = timedOut ? 'The server took too long to respond.' : 'The server could not be reached.';
    throw new ApiError(0, timedOut ? 'TIMEOUT' : 'NETWORK',
      method === 'GET' ? `${message} Check your connection and try again.`
        : `${message} The action was not confirmed. Check its status before trying again.`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
  // These are the only successful API responses that intentionally have no JSON representation.
  if (res.status === 204 || res.status === 205) return undefined as T;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // An HTML catch-all, interstitial or truncated body is not a successful API operation.
  }
  const objectResponse = data !== null && typeof data === 'object' && !Array.isArray(data);
  const error = objectResponse ? (data as { error?: { code?: string; message?: string; details?: unknown } }).error : undefined;
  if ([502, 503, 504].includes(res.status) && !error?.code) {
    throw new ApiError(res.status, 'BACKEND_UNAVAILABLE', 'CampusBus is temporarily unavailable. Try again shortly.');
  }
  if (!res.ok) {
    // An earlier request from a previous session must never clear a newly issued session.
    if (res.status === 401 && error?.code === 'UNAUTHENTICATED' && sessionAtStart && sessionAtStart === csrfToken) {
      window.dispatchEvent(new Event(SESSION_EXPIRED));
    }
    throw new ApiError(res.status, error?.code ?? `HTTP_${res.status}`,
      error?.message ?? 'Something went wrong. Please try again.', error?.details);
  }
  if (!objectResponse) {
    throw new ApiError(res.status, 'INVALID_RESPONSE', method === 'GET'
      ? 'CampusBus returned an unreadable response. Try again shortly.'
      : 'CampusBus could not confirm this action. Check its status before trying again.');
  }
  return data as T;
}
