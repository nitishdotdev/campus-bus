import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import proxy, { classifyUpstreamError } from '../../client/api/proxy.js';

/**
 * The Vercel proxy is the only path the browser uses to reach the API. These tests capture what
 * the backend receives, so forwarding rules are checked on the wire rather than by reading code.
 */

const SECRET = 'x'.repeat(40);
let backend: Server;
let backendUrl: string;
let received: IncomingHttpHeaders[] = [];

interface Captured { status: number; headers: Record<string, string>; body: string }

function fakeRequest(path: string, headers: Record<string, string>, method = 'GET'): any {
  const stream = Readable.from([]);
  return Object.assign(stream, {
    method,
    url: `/api/proxy?__campusbus_path=${path}`,
    headers,
    body: undefined,
    iterator: () => stream[Symbol.asyncIterator]()
  });
}

function fakeResponse(): any {
  const headers: Record<string, string> = {};
  const out: Captured = { status: 0, headers, body: '' };
  return {
    out,
    statusCode: 200,
    setHeader(name: string, value: string | string[]) { headers[name.toLowerCase()] = String(value); },
    end(chunk?: Buffer | string) { out.status = this.statusCode; out.body = chunk ? String(chunk) : ''; }
  };
}

async function viaProxy(path: string, headers: Record<string, string>, method = 'GET'): Promise<Captured> {
  const res = fakeResponse();
  await proxy(fakeRequest(path, headers, method), res);
  return res.out;
}

beforeAll(async () => {
  backend = createServer((req, res) => {
    received.push({ ...req.headers });
    res.setHeader('content-type', 'application/json');
    res.setHeader('x-campusbus-revision', 'a'.repeat(40));
    res.setHeader('x-internal-debug', 'private');
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => backend.listen(0, '127.0.0.1', () => resolve()));
  backendUrl = `http://127.0.0.1:${(backend.address() as AddressInfo).port}`;
  process.env.NODE_ENV = 'test';
  process.env.CAMPUSBUS_BACKEND_ORIGIN = backendUrl;
  process.env.API_PROXY_SECRET = SECRET;
});

afterAll(async () => {
  await new Promise<void>((resolve) => backend.close(() => resolve()));
});

describe('Vercel proxy forwarding', () => {
  it('sets the client address from the platform header, never from a client-supplied one', async () => {
    received = [];
    await viaProxy('config', {
      'x-vercel-forwarded-for': '203.0.113.7',
      'x-campusbus-client-ip': '198.51.100.99',
      'x-campusbus-proxy-key': 'attacker-chosen-key',
      cookie: 'session=abc',
      'sec-fetch-site': 'cross-site',
      origin: 'https://campusbus.example'
    });
    const upstream = received.at(-1)!;
    expect(upstream['x-campusbus-client-ip']).toBe('203.0.113.7');
    expect(upstream['x-campusbus-proxy-key']).toBe(SECRET);
    expect(upstream.cookie).toBe('session=abc');
    expect(upstream['sec-fetch-site']).toBe('cross-site');
  });

  it('drops a platform address that is not a single IP', async () => {
    received = [];
    await viaProxy('config', { 'x-vercel-forwarded-for': '203.0.113.7, 198.51.100.1', origin: 'https://campusbus.example' });
    expect(received.at(-1)!['x-campusbus-client-ip']).toBeUndefined();
  });

  it('forwards only the allow-listed request headers', async () => {
    received = [];
    await viaProxy('config', {
      'x-vercel-forwarded-for': '203.0.113.7',
      'x-internal-debug': 'leak-me',
      authorization: 'Bearer should-not-pass',
      'user-agent': 'probe',
      origin: 'https://campusbus.example'
    });
    const upstream = received.at(-1)!;
    expect(upstream['x-internal-debug']).toBeUndefined();
    expect(upstream.authorization).toBeUndefined();
    expect(upstream['user-agent']).not.toBe('probe');
  });

  it('passes the readiness revision through without exposing internal response headers', async () => {
    const result = await viaProxy('ready', {});
    expect(result.status).toBe(200);
    expect(result.headers['x-campusbus-revision']).toBe('a'.repeat(40));
    expect(result.headers['x-internal-debug']).toBeUndefined();
  });

  it('rejects a path that tries to escape the API prefix', async () => {
    received = [];
    const result = await viaProxy('../admin', { 'x-vercel-forwarded-for': '203.0.113.7' });
    expect(result.status).toBe(404);
    expect(received).toEqual([]);
  });

  it('does not reveal upstream details or the proxy secret on an upstream failure', async () => {
    const refusedUrl = await closedPortUrl();
    process.env.CAMPUSBUS_BACKEND_ORIGIN = refusedUrl;
    const result = await viaProxy('config', { 'x-vercel-forwarded-for': '203.0.113.7' });
    process.env.CAMPUSBUS_BACKEND_ORIGIN = backendUrl;
    expect(result.status).toBe(503);
    expect(result.body).not.toContain(SECRET);
    expect(result.body).not.toContain('127.0.0.1');
    expect(result.body).not.toContain('ECONNREFUSED');
  });

  it('retries a fast connection refusal once for an idempotent request and sends Retry-After', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    process.env.CAMPUSBUS_BACKEND_ORIGIN = await closedPortUrl();
    const result = await viaProxy('config', { 'x-vercel-forwarded-for': '203.0.113.7' });
    process.env.CAMPUSBUS_BACKEND_ORIGIN = backendUrl;
    expect(spy).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(503);
    expect(result.headers['retry-after']).toBe('2');
    spy.mockRestore();
  });

  it('never retries a POST, even on a connection refusal', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    process.env.CAMPUSBUS_BACKEND_ORIGIN = await closedPortUrl();
    const result = await viaProxy('config', { 'x-vercel-forwarded-for': '203.0.113.7', 'content-type': 'application/json' }, 'POST');
    process.env.CAMPUSBUS_BACKEND_ORIGIN = backendUrl;
    expect(spy).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(503);
    spy.mockRestore();
  });
});

describe('upstream failure classification', () => {
  it('finds a refusal nested inside an AggregateError cause', () => {
    const refused = Object.assign(new Error('connect'), { code: 'ECONNREFUSED' });
    const error = new TypeError('fetch failed', { cause: new AggregateError([refused], 'multi') });
    expect(classifyUpstreamError(error)).toEqual({ kind: 'connection', code: 'ECONNREFUSED', fast: true });
  });

  it('classifies an abort or timeout without marking it as fast', () => {
    const error = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    expect(classifyUpstreamError(error)).toEqual({ kind: 'timeout', code: 'TIMEOUT', fast: false });
  });

  it('returns a generic classification for unrecognized errors and handles cycles', () => {
    const cyclic: any = new Error('loop');
    cyclic.cause = cyclic;
    expect(classifyUpstreamError(cyclic)).toEqual({ kind: 'unknown', code: 'UNKNOWN', fast: false });
  });
});

/** Binds a port, closes it, and returns an origin where a connection is actively refused. */
async function closedPortUrl(): Promise<string> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}
