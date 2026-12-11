import { describe, expect, it } from 'vitest';
import { clientEventSchema, routeArea } from '../src/lib/clientEvents.js';

describe('client event route areas', () => {
  it('keeps only the top-level area, dropping identifiers, query strings and fragments', () => {
    expect(routeArea('/driver/trips/4217?ticket=abc#x')).toBe('/driver');
    expect(routeArea('/student/bus/9/chat')).toBe('/student');
    expect(routeArea('/')).toBe('/');
  });

  it('maps anything outside the allowlist to /other', () => {
    expect(routeArea('/evil.example/x')).toBe('/other');
    expect(routeArea('/<script>')).toBe('/other');
    expect(routeArea('https://evil.example/driver')).toBe('/other');
  });
});

describe('client event schema', () => {
  it('refuses a free-text message and any other unknown field', () => {
    expect(clientEventSchema.safeParse({ kind: 'client_error', route: '/student', message: 'boom' }).success).toBe(false);
    expect(clientEventSchema.safeParse({ kind: 'client_error', route: '/student', lat: 12.9716 }).success).toBe(false);
  });

  it('refuses an unknown kind and an error name outside the allowlist', () => {
    expect(clientEventSchema.safeParse({ kind: 'anything_else', route: '/student' }).success).toBe(false);
    expect(clientEventSchema.safeParse({ kind: 'client_error', route: '/student', errorName: 'SecurityError' }).success).toBe(false);
  });

  it('accepts a known kind, route, allowlisted error name and a revision', () => {
    expect(clientEventSchema.safeParse({ kind: 'revision_mismatch', route: '/driver', errorName: 'TypeError', revision: '33b1104' }).success).toBe(true);
    expect(clientEventSchema.safeParse({ kind: 'client_error', route: '/', revision: 'not a sha!' }).success).toBe(false);
  });
});
