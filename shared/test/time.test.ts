import { describe, expect, it } from 'vitest';
import { formatKolkataTime, parseClockMinutes } from '../src/time.js';
import { isValidLatLng } from '../src/geo.js';

describe('time helpers', () => {
  it('renders UTC instants in Asia/Kolkata (UTC+05:30)', () => {
    // 12:30 UTC is 18:00 IST.
    expect(formatKolkataTime('2026-12-03T12:30:00Z')).toMatch(/6:00\s?pm/i);
  });
  it('parses wall-clock times strictly', () => {
    expect(parseClockMinutes('07:45')).toBe(465);
    expect(parseClockMinutes('24:00')).toBeNull();
    expect(parseClockMinutes('7:45')).toBeNull();
  });
  it('rejects the (0,0) placeholder coordinate', () => {
    expect(isValidLatLng({ lat: 0, lng: 0 })).toBe(false);
    expect(isValidLatLng({ lat: 28.6, lng: 77.4 })).toBe(true);
  });
});
