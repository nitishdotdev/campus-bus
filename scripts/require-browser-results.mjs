import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// The browser job must prove it ran a nonempty shard, not merely exit zero.
// The Playwright JSON reporter classifies both explicit skips and unrun tests as skipped.
export function requireBrowserResults(report, expectedIds) {
  const stats = report?.stats;
  if (!stats || !Number.isSafeInteger(stats.expected) || stats.expected < 1
      || stats.skipped !== 0 || stats.unexpected !== 0 || stats.flaky !== 0
      || !Array.isArray(report.errors) || report.errors.length !== 0) {
    throw new Error('Required browser shard must report at least one passing test, with no skipped, unexpected or flaky outcomes.');
  }
  const suites = [...(report.suites ?? [])];
  const passed = [];
  while (suites.length) {
    const suite = suites.pop();
    suites.push(...(suite.suites ?? []));
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        if (test.expectedStatus !== 'passed' || test.status !== 'expected'
            || test.results?.length !== 1 || test.results[0]?.status !== 'passed') {
          throw new Error('Required browser tests must actually pass on their first attempt.');
        }
        passed.push(`${spec.id}:${test.projectName}`);
      }
    }
  }
  if (passed.length !== stats.expected) throw new Error('Required browser test count differs from its report.');
  if (expectedIds !== undefined && (!Array.isArray(expectedIds)
      || JSON.stringify(passed.sort()) !== JSON.stringify(expectedIds))) {
    throw new Error('Executed browser tests differ from the required shard inventory.');
  }
  return passed.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    const expected = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], 'utf8')) : undefined;
    const count = requireBrowserResults(report, expected);
    console.log(`Verified ${count} required browser tests passed without skips or retries.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Required browser shard did not produce a passing report.');
    process.exitCode = 1;
  }
}
