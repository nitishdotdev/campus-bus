import { describe, expect, it } from 'vitest';
import type { FounderAnalytics } from './founderAnalytics';
import { formatFounderReport } from './founderReport';

const sample: FounderAnalytics = {
  range: { start: '2026-12-13', end: '2026-12-14', timezone: 'Asia/Kolkata' },
  asOf: '2026-12-13T18:30:00.000Z',
  coverage: { accountExclusionsConfigured: false, engagement: 'not_collected' },
  users: { total: 12, activeAccounts: 5, registrations: 0, byRole: { student: 8, driver: 3, admin: 1 } },
  colleges: { total: 2, activeStatus: 2, operationallyActive: 1 },
  buses: { total: 1, inService: 1, running: 1 },
  trips: { active: 1, started: 2, completed: 3 },
  daily: []
};

describe('private founder report', () => {
  it('shows the selected period and distinguishes known zero, uncollected activity, and unmatched trip counts', () => {
    const report = formatFounderReport(sample);
    expect(report).toContain('Selected period: 2026-12-13 to 2026-12-14 IST');
    expect(report).toContain('final day was still in progress');
    expect(report).toContain('Test-account exclusions are not configured');
    expect(report).toContain('Accounts created (includes staff provisioning): 0');
    expect(report).toContain('not a completion rate');
    expect(report).toContain('Active-user counts: not collected');
    expect(report).toContain('Observed retention: not reported');
    expect(report).toContain('Not included: anonymous acquisition, public landing conversion, full-population signup retention');
    expect(report).not.toContain('Active accounts · 1 day: 5');
  });

  it('distinguishes insufficient history from measured zero without presenting a closed day as partial', () => {
    const report = formatFounderReport({
      ...sample,
      asOf: '2026-12-14T18:30:00.000Z',
      coverage: { accountExclusionsConfigured: true, engagement: 'limited_actions' },
      engagement: {
        firstRecordedOn: '2026-12-13', retainedSince: '2026-09-15', windowEnd: '2026-12-14',
        dailyActiveUsers: 0, weeklyActiveUsers: null, monthlyActiveUsers: null,
        weeklyActiveStudents: null, firstObservedAccounts: 1,
        retention: { snapshotThrough: '2026-12-14', firstEligibleCohortDay: '2026-12-13',
          returns: [
            { day: 1, eligibleAccounts: 1, returnedAccounts: 0 },
            { day: 7, eligibleAccounts: 0, returnedAccounts: 0 }
          ] }
      }
    });
    expect(report).not.toContain('final day was still in progress');
    expect(report).not.toContain('Test-account exclusions are not configured');
    expect(report).toContain('Active accounts · 1 day: 0');
    expect(report).toContain('Active accounts · 7 days: Insufficient history');
    expect(report).toContain('Coverage can be incomplete');
    expect(report).toContain('not signup retention');
    expect(report).toContain('Day 1: 0% (0 of 1)');
    expect(report).toContain('Day 7: Insufficient history');
  });
});
