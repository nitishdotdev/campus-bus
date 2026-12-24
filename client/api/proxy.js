import { isIP } from 'node:net';

const MAX_BODY = 16 * 1024;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS']);
const REQUEST_HEADERS = ['accept', 'content-type', 'cookie', 'origin', 'sec-fetch-site', 'x-csrf-token'];
const RESPONSE_HEADERS = ['content-type', 'retry-after', 'ratelimit', 'ratelimit-policy', 'x-content-type-options', 'x-campusbus-revision', 'x-request-id'];

// Render's free instances sleep when idle and take longer than 25 seconds to wake, so a 25-second wait
// returned 503 to users in that window. The wait now covers a cold start and stays inside the
// function's maxDuration (vercel.json, 60 seconds) with room for the response to be written.
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 50_000;
const MIN_UPSTREAM_TIMEOUT_MS = 1_000;
const MAX_UPSTREAM_TIMEOUT_MS = 55_000;

export function upstreamTimeoutMs(env = process.env) {
  const configured = Number(env.CAMPUSBUS_UPSTREAM_TIMEOUT_MS);
  if (!Number.isFinite(configured) || configured <= 0) return DEFAULT_UPSTREAM_TIMEOUT_MS;
  return Math.min(MAX_UPSTREAM_TIMEOUT_MS, Math.max(MIN_UPSTREAM_TIMEOUT_MS, Math.round(configured)));
}
const IDEMPOTENT = new Set(['GET', 'HEAD', 'OPTIONS']);
// Connection-level failures that happen before the backend has processed anything.
const FAST_FAILURE_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN']);
const RETRY_DELAY_MS = 150;
const RETRY_AFTER_SECONDS = '2';
const MAX_CAUSE_DEPTH = 5;

/**
 * Walks nested causes and AggregateError members to find the underlying network code.
 * Returns a sanitized classification only; messages and addresses are never returned.
 */
export function classifyUpstreamError(error) {
  const seen = new Set();
  const queue = [{ node: error, depth: 0 }];
  let code;
  let timedOut = false;
  while (queue.length) {
    const { node, depth } = queue.shift();
    if (!node || typeof node !== 'object' || seen.has(node) || depth > MAX_CAUSE_DEPTH) continue;
    seen.add(node);
    if (node.name === 'TimeoutError' || node.name === 'AbortError') timedOut = true;
    if (typeof node.code === 'string' && (code === undefined || FAST_FAILURE_CODES.has(node.code))) {
      code = node.code;
    }
    if (Array.isArray(node.errors)) for (const e of node.errors) queue.push({ node: e, depth: depth + 1 });
    if (node.cause) queue.push({ node: node.cause, depth: depth + 1 });
  }
  if (timedOut) return { kind: 'timeout', code: 'TIMEOUT', fast: false };
  if (code) return { kind: 'connection', code: code.slice(0, 40), fast: FAST_FAILURE_CODES.has(code) };
  return { kind: 'unknown', code: 'UNKNOWN', fast: false };
}

function logUpstreamFailure(method, path, classification, attempts) {
  // Diagnostic only: no URL, headers, cookies or the proxy secret are logged.
  console.error(JSON.stringify({
    event: 'proxy_upstream_failure', method, route: path.split('/')[0] || 'root',
    kind: classification.kind, code: classification.code, attempts
  }));
}

function sendError(res, status, code, message, extraHeaders = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  for (const [name, value] of Object.entries(extraHeaders)) res.setHeader(name, value);
  res.end(JSON.stringify({ error: { code, message } }));
}

function unavailable(res, extraHeaders = {}) {
  return sendError(res, 503, 'BACKEND_UNAVAILABLE', 'CampusBus is temporarily unavailable. Try again shortly.', extraHeaders);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestBody(req) {
  // The Vercel Node runtime exposes a parsed body. Plain Node provides the stream.
  if (req.body !== undefined) {
    return Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export default async function proxy(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const method = req.method ?? 'GET';
  if (!METHODS.has(method)) return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');

  const routes = new URL(req.url ?? '/', 'http://internal.invalid').searchParams;
  const parts = routes.getAll('__campusbus_path');
  const path = parts[0];
  if (parts.length !== 1 || !/^[A-Za-z0-9_-]*(?:\/[A-Za-z0-9_-]+)*$/.test(path ?? '')) {
    return sendError(res, 404, 'NOT_FOUND', 'Not found.');
  }

  try {
    const backend = new URL(process.env.CAMPUSBUS_BACKEND_ORIGIN ?? '');
    // A preview must never inherit production's API or forward its cookies there.
    if (process.env.VERCEL_ENV === 'preview' &&
        backend.origin !== (process.env.VERCEL_GIT_COMMIT_REF === 'release/campusbus-prod-readiness'
        ? 'https://campusbus-pr92-ghaziabad.onrender.com'
        : 'https://campus-bus-isolated-release-preview.onrender.com')) {
      return sendError(res, 503, 'BACKEND_UNAVAILABLE', 'The isolated preview backend is not configured.');
    }
    const secret = process.env.API_PROXY_SECRET;
    const localTest = process.env.NODE_ENV === 'test' && backend.hostname === '127.0.0.1';
    if (!secret || secret.length < 32 || (!localTest && backend.protocol !== 'https:') ||
        backend.username || backend.password || backend.pathname !== '/' || backend.search || backend.hash) {
      return sendError(res, 503, 'BACKEND_UNAVAILABLE', 'CampusBus is temporarily unavailable. Try again shortly.');
    }
    backend.pathname = '/api/' + path;
    routes.delete('__campusbus_path');
    // Vercel shared links can carry this credential. It is never application data.
    routes.delete('_vercel_share');
    backend.search = routes.toString();

    const headers = new Headers();
    for (const name of REQUEST_HEADERS) {
      const value = req.headers[name];
      if (typeof value === 'string') headers.set(name, value);
    }
    const remoteIp = req.headers['x-vercel-forwarded-for'];
    if (typeof remoteIp === 'string' && isIP(remoteIp)) headers.set('x-campusbus-client-ip', remoteIp);
    headers.set('x-campusbus-proxy-key', secret);

    const body = method === 'GET' || method === 'HEAD' ? undefined : await requestBody(req);
    if (body === null || (body && body.length > MAX_BODY)) {
      return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
    }

    const init = {
      method, headers, body: body?.length ? body : undefined,
      redirect: 'manual', signal: AbortSignal.timeout(upstreamTimeoutMs())
    };
    // Only idempotent requests are retried, and only for fast connection failures.
    const maxAttempts = IDEMPOTENT.has(method) ? 2 : 1;
    let upstream;
    for (let attempt = 1; ; attempt++) {
      try {
        upstream = await fetch(backend, init);
        break;
      } catch (error) {
        const classification = classifyUpstreamError(error);
        const retryable = classification.fast && attempt < maxAttempts;
        if (!retryable) {
          logUpstreamFailure(method, path, classification, attempt);
          return unavailable(res, { 'Retry-After': RETRY_AFTER_SECONDS });
        }
        await delay(RETRY_DELAY_MS);
      }
    }

    // Never forward a redirect that might move the browser session to another origin.
    if (upstream.status >= 300 && upstream.status < 400) {
      return sendError(res, 502, 'BACKEND_UNAVAILABLE', 'CampusBus is temporarily unavailable. Try again shortly.');
    }
    res.statusCode = upstream.status;
    for (const name of RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    const cookies = upstream.headers.getSetCookie();
    if (cookies.length) res.setHeader('Set-Cookie', cookies);
    res.end(upstream.body ? Buffer.from(await upstream.arrayBuffer()) : undefined);
  } catch (error) {
    // Upstream error details and the credentials used on this hop stay server-side.
    logUpstreamFailure(method, path, classifyUpstreamError(error), 1);
    unavailable(res, { 'Retry-After': RETRY_AFTER_SECONDS });
  }
}
