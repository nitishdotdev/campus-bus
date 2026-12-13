import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const observe = process.argv.includes('--observe');
if (process.argv.slice(2).some(arg => arg !== '--observe')) {
  console.error('Usage: node scripts/test-reliability-mutations.mjs [--observe]');
  process.exit(2);
}
const scenarios = [
  {
    name: 'late receipt presents an old capture as current',
    source: 'shared/src/tracking.ts',
    spec: 'shared/test/tracking.test.ts',
    before: 'Math.min(input.lastAcceptedAtMs, capturedAt)',
    after: 'input.lastAcceptedAtMs'
  },
  {
    name: 'viewer ignores a deployment-specific stale age',
    source: 'shared/src/tracking.ts',
    spec: 'shared/test/tracking.test.ts',
    before: 'ageS > t.staleAfterS',
    after: 'ageS > DEFAULT_THRESHOLDS.staleAfterS'
  },
  {
    name: 'viewer ignores a deployment-specific accuracy threshold',
    source: 'shared/src/tracking.ts',
    spec: 'shared/test/tracking.test.ts',
    before: 'input.accuracyM > t.poorAccuracyM',
    after: 'input.accuracyM > DEFAULT_THRESHOLDS.poorAccuracyM'
  },
  {
    name: 'older vehicle event replaces newer map state',
    source: 'shared/src/liveState.ts',
    spec: 'shared/test/liveState.test.ts',
    before: 'current && bus.version < current.version',
    after: 'current && bus.version > current.version'
  },
  {
    name: 'inaccurate position does not interrupt arrival dwell',
    source: 'shared/src/stops.ts',
    spec: 'shared/test/dwell.test.ts',
    before: 'if (!(fix.accuracyM <= cfg.maxAccuracyM)) {\n    return state.candidate ? { ...state, candidate: null } : state;',
    after: 'if (!(fix.accuracyM <= cfg.maxAccuracyM)) {\n    return state;'
  },
  {
    name: 'exact accuracy boundary is treated as invalid',
    source: 'shared/src/stops.ts',
    spec: 'shared/test/dwell.test.ts',
    before: 'fix.accuracyM <= cfg.maxAccuracyM',
    after: 'fix.accuracyM < cfg.maxAccuracyM'
  },
  {
    name: 'stop marked reached before full dwell',
    source: 'shared/src/stops.ts',
    spec: 'shared/test/dwell.test.ts',
    before: 'fix.recordedAtMs - candidate.sinceMs >= cfg.dwellMs',
    after: 'fix.recordedAtMs - candidate.sinceMs >= cfg.dwellMs - 1'
  }
];

// Only pure shared-module copies are run. No app server, database, network
// providers, inherited secret env vars, production targets, or Git writes.
const workspace = mkdtempSync(resolve(tmpdir(), 'campusbus-mutation-'));
function run(spec, resultFile) {
  const result = spawnSync(process.execPath, [
    resolve(root, 'node_modules/vitest/vitest.mjs'), 'run', '--root', workspace,
    '--reporter=json', '--outputFile', resultFile, spec
  ], {
    cwd: workspace,
    env: { PATH: process.env.PATH, HOME: workspace, CI: '1', NO_COLOR: '1' },
    encoding: 'utf8',
    timeout: 20_000
  });
  let report;
  try { report = JSON.parse(readFileSync(resultFile, 'utf8')); } catch { /* no valid completion report */ }
  return { result, report };
}
try {
  symlinkSync(resolve(root, 'node_modules'), resolve(workspace, 'node_modules'), 'junction');
  cpSync(resolve(root, 'shared'), resolve(workspace, 'shared'), {
    recursive: true, filter: path => !/(?:^|[/\\])(?:dist|node_modules)(?:[/\\]|$)/.test(path)
  });
  const specs = new Set(scenarios.map(item => item.spec));
  let blocked = false;
  for (const [index, spec] of [...specs].entries()) {
    const { result, report } = run(spec, resolve(workspace, `baseline-${index}.json`));
    if (result.status !== 0 || !report?.numPassedTests || report.numFailedTests) {
      console.error(`INVALID BASELINE: ${spec}. ${result.error?.message ?? result.stderr?.trim() ?? ''}`);
      blocked = true;
    } else console.log(`BASELINE ${spec}: ${report.numPassedTests} passed`);
  }
  let survivors = 0;
  if (!blocked) {
    for (const [index, scenario] of scenarios.entries()) {
      const path = resolve(workspace, scenario.source);
      const original = readFileSync(path, 'utf8');
      if (original.split(scenario.before).length !== 2) {
        console.error(`INVALID: ${scenario.name} (source anchor changed)`);
        blocked = true;
        continue;
      }
      try {
        writeFileSync(path, original.replace(scenario.before, scenario.after));
        const { result, report } = run(scenario.spec, resolve(workspace, `mutation-${index}.json`));
        if (result.status === 0 && report?.numPassedTests > 0 && report.numFailedTests === 0) {
          survivors++;
          console.log(`SURVIVED: ${scenario.name}`);
        } else if (result.status === 1 && report?.numFailedTests > 0) {
          const failures = (report.testResults ?? []).flatMap(test => test.assertionResults ?? [])
            .filter(test => test.status === 'failed');
          if (failures.length) {
            console.log(`KILLED: ${scenario.name} → ${failures.map(test => test.title).join('; ')}`);
          } else {
            console.error(`INVALID: ${scenario.name} (no individual test failure)`);
            blocked = true;
          }
        } else {
          console.error(`${result.error?.code === 'ETIMEDOUT' ? 'TIMED OUT' : 'INVALID'}: ${scenario.name}`);
          blocked = true;
        }
      } finally {
        writeFileSync(path, original);
      }
    }
  }
  if (blocked || (survivors > 0 && !observe)) process.exitCode = 1;
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
