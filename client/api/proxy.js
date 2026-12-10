import { isIP } from 'node:net';

const MAX_BODY = 16 * 1024;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS']);
const REQUEST_HEADERS = ['accept', 'content-type', 'cookie', 'origin', 'x-csrf-token'];
const RESPONSE_HEADERS = ['content-type', 'retry-after', 'ratelimit', 'ratelimit-policy', 'x-content-type-options', 'x-campusbus-revision'];

function sendError(res, status, code, message) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ error: { code, message } }));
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
    const secret = process.env.API_PROXY_SECRET;
    const localTest = process.env.NODE_ENV === 'test' && backend.hostname === '127.0.0.1';
    if (!secret || secret.length < 32 || (!localTest && backend.protocol !== 'https:') ||
        backend.username || backend.password || backend.pathname !== '/' || backend.search || backend.hash) {
      return sendError(res, 503, 'BACKEND_UNAVAILABLE', 'CampusBus is temporarily unavailable. Try again shortly.');
    }
    backend.pathname = '/api/' + path;
    routes.delete('__campusbus_path');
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

    const upstream = await fetch(backend, {
      method, headers, body: body?.length ? body : undefined,
      redirect: 'manual', signal: AbortSignal.timeout(25_000)
    });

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
  } catch {
    // Upstream error details and the credentials used on this hop stay server-side.
    sendError(res, 503, 'BACKEND_UNAVAILABLE', 'CampusBus is temporarily unavailable. Try again shortly.');
  }
}
