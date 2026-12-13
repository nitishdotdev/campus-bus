import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// The browser job must prove it ran a nonempty shard, not merely exit zero.
// The Playwright JSON reporter classifies both explicit skips and unrun tests as skipped.
export function requireBrowserResults(report) {
  const stats = report?.stats;
  if (!stats || !Number.isSafeInteger(stats.expected) || stats.expected < 1
      || stats.skipped !== 0 || stats.unexpected !== 0 || stats.flaky !== 0
      || !Array.isArray(report.errors) || report.errors.length !== 0) {
    throw new Error('Required browser shard must report at least one passing test, with no skipped, unexpected or flaky outcomes.');
  }
  return stats.expected;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const count = requireBrowserResults(JSON.parse(readFileSync(process.argv[2], 'utf8')));
    console.log(`Verified ${count} required browser tests passed without skips or retries.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Required browser shard did not produce a passing report.');
    process.exitCode = 1;
  }
}
