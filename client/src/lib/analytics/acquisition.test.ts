import { describe, expect, it } from 'vitest';
import { acquisitionPath, ATTRIBUTION_TTL_MS, parseCampaign, updateAttribution } from './acquisition';

describe('privacy-safe acquisition', () => {
  const origin = 'https://mycampusbus.vercel.app';
  it('permits only exact public routes on the canonical production origin', () => {
    expect(acquisitionPath(origin, '/features')).toBe('/features');
    for (const path of ['/admin', '/student', '/demo/student', '/signup', '/reset-password', '/features?utm_source=x']) {
      expect(acquisitionPath(origin, path)).toBeNull();
    }
    expect(acquisitionPath('https://campusbus-preview.vercel.app', '/')).toBeNull();
  });

  it('accepts all five controlled campaign keys without retaining unrelated values', () => {
    expect(parseCampaign('?utm_source=x&utm_medium=social&utm_campaign=public-launch-2026-12&utm_content=launch-post&utm_term=bus-tracking&redirect=%2Fprivate')).toEqual({
      utm_source: 'x',
      utm_medium: 'social',
      utm_campaign: 'public-launch-2026-12',
      utm_content: 'launch-post',
      utm_term: 'bus-tracking',
    });
  });

  it('drops duplicate, malformed and free-text properties', () => {
    expect(parseCampaign('?utm_source=x&utm_source=linkedin')).toBeUndefined();
    expect(parseCampaign('?utm_source=https%3A%2F%2Fexample.com')).toBeUndefined();
    expect(parseCampaign('?utm_source=x&utm_term=private%40example.com&utm_content=%E0')).toEqual({ utm_source: 'x' });
    expect(parseCampaign('?utm_source=x&utm_term=' + 'x'.repeat(1024))).toBeUndefined();
  });

  it('keeps first touch, updates last non-direct touch, and honors expiry and revocation', () => {
    const instagram = parseCampaign('?utm_source=instagram');
    const github = parseCampaign('?utm_source=github');
    const first = updateAttribution(undefined, instagram, 100, true);
    const next = updateAttribution(first, github, 200, true);
    expect(next).toEqual({ first: { utm_source: 'instagram' }, last: { utm_source: 'github' }, firstAt: 100, lastAt: 200 });
    expect(updateAttribution(next, undefined, 250, true)).toEqual(next);
    expect(updateAttribution(next, github, 250, false)).toBeUndefined();
    expect(updateAttribution(next, undefined, ATTRIBUTION_TTL_MS + 100, true)).toBeUndefined();
    expect(updateAttribution(next, github, 150, true)).toEqual({
      first: { utm_source: 'github' }, last: { utm_source: 'github' }, firstAt: 150, lastAt: 150,
    });
  });
});
