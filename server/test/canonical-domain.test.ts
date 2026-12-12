import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Guards against the retired frontend hostname returning to active configuration.
// Historical records keep their original references: test reports, audit findings, and this file.
const OBSOLETE_HOST = ['ccampusbus', 'vercel', 'app'].join('.');
const obsoleteHostPattern = new RegExp(OBSOLETE_HOST.replace(/\./g, '\\.'), 'i');
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

const HISTORICAL_FILES = new Set([
  'TEST_REPORT.md',
  'CAMPUSBUS_AUDIT_FINDINGS.md',
  'server/test/canonical-domain.test.ts'
]);

function trackedFiles(): string[] {
  const output = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' });
  return output.split('\0').filter(Boolean);
}

describe('canonical production domain', () => {
  it('no active tracked file references the retired frontend hostname', () => {
    const offenders: string[] = [];
    for (const file of trackedFiles()) {
      if (HISTORICAL_FILES.has(file)) continue;
      const full = fileURLToPath(new URL(file, `file://${repoRoot}`));
      let stats;
      try {
        stats = statSync(full);
      } catch {
        continue; // deleted in the working tree
      }
      if (!stats.isFile() || stats.size > 2_000_000) continue;
      const text = readFileSync(full, 'utf8');
      if (text.includes('\u0000')) continue; // binary
      if (obsoleteHostPattern.test(text)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it('production frontend origin is the canonical host', async () => {
    const { PRODUCTION_ORIGIN } = await import('../../client/src/lib/publicSite.ts');
    expect(PRODUCTION_ORIGIN).toBe('https://mycampusbus.vercel.app');
  });
});
