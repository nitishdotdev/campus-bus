import { expect, it } from 'vitest';
import type { Request } from 'express';
import { rateLimitAddress } from '../src/lib/rateLimitAddress.js';

it('uses only an authenticated platform-forwarded address for rate limiting', () => {
  const proxyKey = 'configured-proxy-key-for-isolated-test';
  const edge = '192.0.2.4';
  const visitor = '198.51.100.12';
  const request = (address: string, key?: string) => ({
    ip: edge,
    get: (name: string) => name === 'x-campusbus-client-ip' ? address : key
  } as Request);
  expect(rateLimitAddress(request(visitor, proxyKey), proxyKey)).toBe(visitor);
  expect(rateLimitAddress(request(visitor, 'incorrect'), proxyKey)).toBe(edge);
  expect(rateLimitAddress(request(visitor), proxyKey)).toBe(edge);
  expect(rateLimitAddress(request('invalid', proxyKey), proxyKey)).toBe(edge);
});
