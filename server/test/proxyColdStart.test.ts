import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import proxy, { DEFAULT_UPSTREAM_TIMEOUT_MS, upstreamTimeoutMs } from '../../client/api/proxy.js';

/**
 * Regression: the Vercel proxy gave up after 25 seconds, and a Render free instance that was asleep
 * took longer than that to wake. Users then received 503 BACKEND_UNAVAILABLE for a service that was
 * starting up. These tests pin the wait budget and show, on the wire, that a slow first answer is
 * served once the budget covers it.
 */

const SECRET = 'y'.repeat(40);
const FIRST_ANSWER_DELAY_MS = 1_500;
let backend: Server;

function fakeRequest(path: string): any {
  const stream = Readable.from([]);
  return Object.assign(stream, {
    method: 'GET',
    url: `/api/proxy?__campusbus_path=${path}`,
    headers: { accept: 'application/json' },
    body: undefined,
    iterator: () => stream[Symbol.asyncIterator]()
  });
}

function fakeResponse(): any {
  const headers: Record<string, string> = {};
  const out = { status: 0, headers, body: '' };
  return {
    out,
    statusCode: 200,
    setHeader(name: string, value: string | string[]) { headers[name.toLowerCase()] = String(value); },
    end(chunk?: Buffer | string) { out.status = this.statusCode; out.body = chunk ? String(chunk) : ''; }
  };
}

async function viaProxy(path: string) {
  const res = fakeResponse();
  await proxy(fakeRequest(path), res);
  return res.out;
}

beforeAll(async () => {
  backend = createServer((_req, res) => {
    // Imitates a cold Render instance: the first answer arrives after a delay, then the service is warm.
    setTimeout(() => {
      res.setHeader('content-type', 'application/json');
      res.setHeader('x-campusbus-revision', 'b'.repeat(40));
      res.end(JSON.stringify({ status: 'ready' }));
    }, FIRST_ANSWER_DELAY_MS);
  });
  await new Promise<void>((done) => backend.listen(0, '127.0.0.1', () => done()));
  process.env.NODE_ENV = 'test';
  process.env.CAMPUSBUS_BACKEND_ORIGIN = `http://127.0.0.1:${(backend.address() as AddressInfo).port}`;
  process.env.API_PROXY_SECRET = SECRET;
});

afterAll(async () => {
  delete process.env.CAMPUSBUS_UPSTREAM_TIMEOUT_MS;
  await new Promise<void>((done) => backend.close(() => done()));
});

describe('proxy upstream wait budget', () => {
  it('defaults to a budget that covers a cold start and fits the function duration', () => {
    const vercel = JSON.parse(readFileSync(new URL('../../client/vercel.json', import.meta.url), 'utf8')) as {
      functions: Record<string, { maxDuration: number }>;
    };
    const maxDurationMs = vercel.functions['api/proxy.js'].maxDuration * 1000;
    expect(upstreamTimeoutMs({})).toBe(DEFAULT_UPSTREAM_TIMEOUT_MS);
    expect(DEFAULT_UPSTREAM_TIMEOUT_MS).toBeGreaterThan(25_000);
    expect(DEFAULT_UPSTREAM_TIMEOUT_MS).toBeLessThan(maxDurationMs);
  });

  it('clamps overrides and ignores invalid values', () => {
    expect(upstreamTimeoutMs({ CAMPUSBUS_UPSTREAM_TIMEOUT_MS: '500' })).toBe(1_000);
    expect(upstreamTimeoutMs({ CAMPUSBUS_UPSTREAM_TIMEOUT_MS: '600000' })).toBe(55_000);
    expect(upstreamTimeoutMs({ CAMPUSBUS_UPSTREAM_TIMEOUT_MS: 'soon' })).toBe(DEFAULT_UPSTREAM_TIMEOUT_MS);
    expect(upstreamTimeoutMs({ CAMPUSBUS_UPSTREAM_TIMEOUT_MS: '0' })).toBe(DEFAULT_UPSTREAM_TIMEOUT_MS);
  });

  it('gives up before a slow first answer when the budget is shorter than the wake-up time', async () => {
    process.env.CAMPUSBUS_UPSTREAM_TIMEOUT_MS = '1000';
    const result = await viaProxy('ready');
    expect(result.status).toBe(503);
    expect(JSON.parse(result.body).error.code).toBe('BACKEND_UNAVAILABLE');
    expect(result.headers['retry-after']).toBeDefined();
  });

  it('serves the slow first answer when the budget covers the wake-up time', async () => {
    process.env.CAMPUSBUS_UPSTREAM_TIMEOUT_MS = String(FIRST_ANSWER_DELAY_MS + 3_000);
    const result = await viaProxy('ready');
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ status: 'ready' });
  });
});
