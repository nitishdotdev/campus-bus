export const DISPLAY_TIME_ZONE = 'Asia/Kolkata';

/** Formats an instant for people in India, e.g. "3 Dec, 6:30:05 pm". */
export function formatKolkataDateTime(value: string | number | Date): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: DISPLAY_TIME_ZONE,
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  }).format(new Date(value));
}

/** Formats only the clock time in Asia/Kolkata, e.g. "6:30 pm". */
export function formatKolkataTime(value: string | number | Date): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: DISPLAY_TIME_ZONE,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }).format(new Date(value));
}

/** Converts an "HH:MM" or "HH:MM:SS" wall-clock time to minutes after midnight. */
export function parseClockMinutes(hhmm: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)(?::00)?$/.exec(hhmm);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}
