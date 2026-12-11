import { describe, expect, it } from 'vitest';
import { clientEventSchema, safeRoute, scrubMessage } from '../src/lib/clientEvents.js';

describe('client event scrubbing', () => {
  it('removes email addresses, long tokens and precise coordinates from messages', () => {
    const scrubbed = scrubMessage(
      'failed for asha.k@college.example token=abcdefghijklmnopqrstuvwxyz0123456789 at 12.971598, 77.594566'
    );
    expect(scrubbed).not.toContain('@');
    expect(scrubbed).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    expect(scrubbed).not.toMatch(/\d\.\d{3,}/);
    expect(scrubbed).toContain('[email]');
    expect(scrubbed).toContain('[token]');
    expect(scrubbed).toContain('[number]');
  });

  it('keeps short, ordinary messages readable and caps their length', () => {
    expect(scrubMessage('Cannot read properties of undefined')).toBe('Cannot read properties of undefined');
    expect(scrubMessage('word '.repeat(100))).toHaveLength(200);
  });
});

describe('client event routes', () => {
  it('drops the query string and fragment, which can carry tickets', () => {
    expect(safeRoute('/driver/live-location?ticket=abc#x')).toBe('/driver/live-location');
  });

  it('replaces paths with unexpected characters', () => {
    expect(safeRoute('/driver/<script>')).toBe('/[other]');
    expect(safeRoute('https://evil.example/x')).toBe('/[other]');
  });
});

describe('client event schema', () => {
  it('rejects unknown fields and unknown kinds', () => {
    expect(clientEventSchema.safeParse({ kind: 'client_error', route: '/student', extra: 1 }).success).toBe(false);
    expect(clientEventSchema.safeParse({ kind: 'anything_else', route: '/student' }).success).toBe(false);
  });

  it('accepts a known kind with a route and an optional revision', () => {
    expect(clientEventSchema.safeParse({ kind: 'revision_mismatch', route: '/driver', revision: '33b1104' }).success).toBe(true);
    expect(clientEventSchema.safeParse({ kind: 'client_error', route: '/', revision: 'not a sha!' }).success).toBe(false);
  });
});
