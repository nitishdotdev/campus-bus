import { describe, expect, it } from 'vitest';
import { matchesBus } from './busSearch';

const bus = { busCode: 'CB-01', busId: 1, registrationNumber: 'DEMO-0001', routeName: 'North campus' };
const route = { code: 'N-01', stops: [{ name: 'Library gate' }] };

describe('student journey search', () => {
  it('matches bus, registration, route and stop names case insensitively', () => {
    for (const term of [' cb-01 ', 'demo-00', 'north', 'N-01', 'Library GATE']) {
      expect(matchesBus(bus, route, term, false)).toBe(true);
    }
    expect(matchesBus(bus, undefined, 'Library', false)).toBe(false);
    expect(matchesBus(bus, undefined, 'CB-01', false)).toBe(true);
  });

  it('never associates a real college bus with a demo name', () => {
    expect(matchesBus(bus, route, 'Campus Express', false)).toBe(false);
    expect(matchesBus(bus, route, 'Campus Express', true)).toBe(true);
  });
});
