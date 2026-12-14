import type { FounderAnalytics } from './founderAnalytics';
import { todayInKolkata } from './founderAnalytics';

const number = new Intl.NumberFormat('en-IN');
const percent = new Intl.NumberFormat('en-IN', { style: 'percent', maximumFractionDigits: 1 });

export function formatFounderReport(data: FounderAnalytics): string {
  const { range, asOf, coverage, users, colleges, trips, engagement } = data;
  const reportDay = todayInKolkata(new Date(asOf));
  const days = range.start === range.end ? range.start : `${range.start} to ${range.end}`;
  const lines = [
    'CampusBus founder report · private',
    `Selected period: ${days} IST`,
    `Source: CampusBus database · snapshot ${asOf}`,
    ...(range.end === reportDay ? ['The final day was still in progress at the snapshot time.'] : []),
    ...(!coverage.accountExclusionsConfigured ? ['Test-account exclusions are not configured; figures may include test accounts.'] : []),
    '',
    `Accounts created (includes staff provisioning): ${number.format(users.registrations)}`,
    `Enabled colleges with qualifying trip starts: ${number.format(colleges.operationallyActive)}`,
    `Qualifying trip starts: ${number.format(trips.started)}`,
    `Qualifying trip completions: ${number.format(trips.completed)}`,
    'Starts and completions are independent counts, not a completion rate.'
  ];

  const operations = data.operations;
  if (operations) {
    const classified = operations.classifiedTripEndings;
    lines.push(
      '',
      `Explicit completion among classified endings: ${classified > 0
        ? `${percent.format(trips.completed / classified)} (${number.format(trips.completed)} of ${number.format(classified)})`
        : 'No classified endings in this period'}`,
      `Administrative endings: ${number.format(operations.administrativelyEndedTrips)}; unclassified endings: ${number.format(operations.unclassifiedTripEndings)} (excluded from the rate).`,
      `New colleges with a completed trip by period end: ${number.format(operations.newlyRegisteredCollegesWithCompletedTrip)} of ${number.format(operations.newlyRegisteredColleges)}.`,
      ...(operations.newlyRegisteredCollegesWithCompletedTrip < operations.newlyRegisteredColleges
        ? ['Next check: identify which new colleges need help getting a first trip completed.'] : [])
    );
  }

  if (engagement) {
    const count = (value: number | null) => value === null ? 'Insufficient history' : number.format(value);
    lines.push(
      '',
      `Limited measured activity, windows ending ${engagement.windowEnd} IST:`,
      `Active accounts · 1 day: ${count(engagement.dailyActiveUsers)}`,
      `Active accounts · 7 days: ${count(engagement.weeklyActiveUsers)}`,
      `Active accounts · 30 days: ${count(engagement.monthlyActiveUsers)}`,
      'Only eligible new student route saves and driver trip starts are measured. Coverage can be incomplete.'
    );
  } else {
    lines.push('', 'Active-user counts: not collected.');
  }

  const retention = engagement?.retention;
  if (retention) {
    lines.push('', `Observed exact-day returns (not signup retention), closed through ${retention.snapshotThrough} IST:`);
    for (const { day, eligibleAccounts, returnedAccounts } of retention.returns) {
      const result = eligibleAccounts === 0
        ? 'Insufficient history'
        : `${percent.format(returnedAccounts / eligibleAccounts)} (${number.format(returnedAccounts)} of ${number.format(eligibleAccounts)})`;
      lines.push(`Day ${day}: ${result}`);
    }
  } else {
    lines.push('Observed retention: not reported.');
  }

  lines.push(
    '',
    'Not included: acquisition, conversion, signup retention, search performance, platform reliability and feedback.',
    'For current reliability and feedback, use the separate Super Admin views.'
  );
  return lines.join('\n');
}
