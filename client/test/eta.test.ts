import { expect, it } from 'vitest';
import { formatEtaMinutes } from '../src/lib/studentData';

it('does not invent ETA or a precision range the service did not return', () => {
  expect(formatEtaMinutes(null, null)).toBe('Unavailable');
  expect(formatEtaMinutes(130, null)).toBe('About 2 min');
  expect(formatEtaMinutes(130, 65)).toBe('About 2 min (±2 min)');
});
