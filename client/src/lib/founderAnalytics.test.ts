import { describe, expect, it } from 'vitest';
import { presetRange, todayInKolkata, validateAnalyticsRange } from './founderAnalytics';

describe('founder analytics calendar filters', () => {
  it('uses midnight in Kolkata, not local browser or UTC midnight', () => {
    expect(todayInKolkata(new Date('2026-12-13T18:29:59Z'))).toBe('2026-12-13');
    expect(todayInKolkata(new Date('2026-12-13T18:30:00Z'))).toBe('2026-12-14');
  });

  it('includes the end date and handles leap years', () => {
    const instant = new Date('2024-03-01T00:00:00Z');
    expect(presetRange('7', instant)).toEqual({ start: '2024-02-24', end: '2024-03-01' });
    expect(presetRange('today', instant)).toEqual({ start: '2024-03-01', end: '2024-03-01' });
    expect(validateAnalyticsRange(presetRange('90', instant), instant)).toBeNull();
  });

  it('rejects nonexistent dates, future dates, reversal and spans longer than 90 inclusive days', () => {
    const instant = new Date('2024-03-31T12:00:00Z');
    expect(validateAnalyticsRange({ start: '2024-02-30', end: '2024-03-01' }, instant)).not.toBeNull();
    expect(validateAnalyticsRange({ start: '2024-03-01', end: '2024-04-01' }, instant)).not.toBeNull();
    expect(validateAnalyticsRange({ start: '2024-03-31', end: '2024-03-30' }, instant)).not.toBeNull();
    expect(validateAnalyticsRange({ start: '2024-01-01', end: '2024-03-31' }, instant)).not.toBeNull();
    expect(validateAnalyticsRange({ start: '2024-01-02', end: '2024-03-31' }, instant)).toBeNull();
  });
});
