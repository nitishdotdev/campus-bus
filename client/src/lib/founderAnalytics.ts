import { DISPLAY_TIME_ZONE } from '@campusbus/shared';
import { api } from './api';

export type AnalyticsRange = { start: string; end: string };
export type AnalyticsPreset = 'today' | '7' | '30' | '90' | 'custom';

export interface FounderAnalytics {
  range: AnalyticsRange & { timezone: typeof DISPLAY_TIME_ZONE };
  asOf: string;
  coverage: { accountExclusionsConfigured: boolean; engagement: 'not_collected' | 'limited_actions' };
  users: { total: number; activeAccounts: number; registrations: number; studentEnrollmentPaths?: { publicDirectory: number; invitation: number; unknown: number }; byRole: { student: number; driver: number; admin: number } };
  colleges: { total: number; activeStatus: number; operationallyActive: number };
  buses: { total: number; inService: number; running: number };
  trips: { active: number; started: number; completed: number };
  operations?: {
    classifiedTripEndings: number;
    administrativelyEndedTrips: number;
    unclassifiedTripEndings: number;
    newlyRegisteredColleges: number;
    newlyRegisteredCollegesWithCompletedTrip: number;
  };
  engagement?: {
    firstRecordedOn: string | null;
    retainedSince: string;
    windowEnd: string;
    dailyActiveUsers: number | null;
    weeklyActiveUsers: number | null;
    monthlyActiveUsers: number | null;
    weeklyActiveStudents: number | null;
    firstObservedAccounts: number | null;
    features?: { studentRouteSavers: number | null; studentLiveRouteViewers: number | null;
      driverTripStarters: number | null; collegeAdminAssignmentCreators: number | null };
    acquisition?: Array<{ source: string; accounts: number }>;
    signupCohort?: { activationEligible: number; activatedWithinSevenDays: number;
      returns: Array<{ day: 1 | 7 | 30; eligibleAccounts: number; returnedAccounts: number }> };
    retention?: {
      snapshotThrough: string;
      firstEligibleCohortDay: string | null;
      returns: Array<{ day: 1 | 7 | 30; eligibleAccounts: number; returnedAccounts: number }>;
    };
  };
  daily: Array<{ date: string; registrations: number; tripsStarted: number; tripsCompleted: number }>;
}

const dayMs = 86_400_000;
const kolkataDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: DISPLAY_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit'
});

export function todayInKolkata(now = new Date()): string {
  const parts = kolkataDate.formatToParts(now);
  const part = (name: 'year' | 'month' | 'day') => parts.find(({ type }) => type === name)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function calendarDateMs(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const utc = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(utc) && new Date(utc).toISOString().slice(0, 10) === value ? utc : NaN;
}

export function presetRange(preset: Exclude<AnalyticsPreset, 'custom'>, now = new Date()): AnalyticsRange {
  const end = todayInKolkata(now);
  const span = preset === 'today' ? 1 : Number(preset);
  const start = new Date(calendarDateMs(end) - (span - 1) * dayMs).toISOString().slice(0, 10);
  return { start, end };
}

export function validateAnalyticsRange({ start, end }: AnalyticsRange, now = new Date()): string | null {
  const startMs = calendarDateMs(start);
  const endMs = calendarDateMs(end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 'Enter valid start and end dates.';
  if (start < '2000-01-01') return 'Choose a start date on or after January 1, 2000.';
  if (startMs > endMs) return 'The start date must come before or match the end date.';
  if (end > todayInKolkata(now)) return 'The end date cannot be in the future.';
  if (endMs - startMs >= 90 * dayMs) return 'Choose a date range of 90 days or less.';
  return null;
}

export function getFounderAnalytics(range: AnalyticsRange, signal: AbortSignal) {
  return api<FounderAnalytics>('GET', `/api/super-admin/analytics?${new URLSearchParams(range)}`, undefined, signal);
}
