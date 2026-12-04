import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { Request } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';

export function validProxyKey(presented: string | undefined, secret: string | undefined): boolean {
  if (!presented || !secret) return false;
  const expected = Buffer.from(secret);
  const actual = Buffer.from(presented);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function rateLimitAddress(req: Request, proxySecret?: string): string {
  const forwarded = req.get('x-campusbus-client-ip');
  if (forwarded && isIP(forwarded) && validProxyKey(req.get('x-campusbus-proxy-key'), proxySecret)) {
    return ipKeyGenerator(forwarded);
  }
  return ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? 'unknown');
}
