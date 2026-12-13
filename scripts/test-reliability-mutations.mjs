import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
    expected: ['does not make a delayed fix Live merely by receiving it'],
    before: 'Math.min(input.lastAcceptedAtMs, capturedAt)',
    after: 'input.lastAcceptedAtMs'
  },
  {
    name: 'viewer ignores a deployment-specific stale age',
    source: 'shared/src/tracking.ts',
    spec: 'shared/test/tracking.test.ts',
    expected: ['uses the configured stale boundary rather than the default 60 seconds'],
    before: 'ageS > t.staleAfterS',
    after: 'ageS > DEFAULT_THRESHOLDS.staleAfterS'
  },
  {
    name: 'viewer ignores a deployment-specific accuracy threshold',
    source: 'shared/src/tracking.ts',
    spec: 'shared/test/tracking.test.ts',
    expected: ['uses the configured accuracy threshold even for a newly received fix'],
    before: 'input.accuracyM > t.poorAccuracyM',
    after: 'input.accuracyM > DEFAULT_THRESHOLDS.poorAccuracyM'
  },
  {
    name: 'older vehicle event replaces newer map state',
    source: 'shared/src/liveState.ts',
    spec: 'shared/test/liveState.test.ts',
    expected: [
      'ignores an older snapshot that arrives after a newer event',
      'accepts a newer state and an equal-version re-delivery of the same state',
      'keeps a disabled bus so a late active event cannot resurrect it'
    ],
    before: 'current && bus.version < current.version',
    after: 'current && bus.version > current.version'
  },
  {
    name: 'inaccurate position does not interrupt arrival dwell',
    source: 'shared/src/stops.ts',
    spec: 'shared/test/dwell.test.ts',
    expected: ['requires a new full dwell after a low-confidence fix interrupts stop confirmation'],
    before: 'if (!(fix.accuracyM <= cfg.maxAccuracyM)) {\n    return state.candidate ? { ...state, candidate: null } : state;',
    after: 'if (!(fix.accuracyM <= cfg.maxAccuracyM)) {\n    return state;'
  },
  {
    name: 'exact accuracy boundary is treated as invalid',
    source: 'shared/src/stops.ts',
    spec: 'shared/test/dwell.test.ts',
    expected: ['requires a new full dwell after a low-confidence fix interrupts stop confirmation'],
    before: 'fix.accuracyM <= cfg.maxAccuracyM',
    after: 'fix.accuracyM < cfg.maxAccuracyM'
  },
  {
    name: 'stop marked reached before full dwell',
    source: 'shared/src/stops.ts',
    spec: 'shared/test/dwell.test.ts',
    expected: ['requires a new full dwell after a low-confidence fix interrupts stop confirmation'],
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
    '--no-cache', '--reporter=json', '--outputFile', resultFile, spec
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
const assertions = report => (report?.testResults ?? []).flatMap(test => test.assertionResults ?? []);
const inventory = report => assertions(report).map(test => test.fullName).sort().join('\n');
const runnerError = result => result.error || result.signal ||
  /Unhandled (?:Errors?|Rejection|Exception)/i.test(`${result.stdout}\n${result.stderr}`);

try {
  symlinkSync(resolve(root, 'node_modules'), resolve(workspace, 'node_modules'), 'junction');
  cpSync(resolve(root, 'shared'), resolve(workspace, 'shared'), {
    recursive: true,
    filter(path) {
      if (/(?:^|[/\\])(?:dist|node_modules)(?:[/\\]|$)/.test(path)) return false;
      if (lstatSync(path).isSymbolicLink()) throw new Error('Refusing to copy a symlink into the mutation workspace');
      return true;
    }
  });
  // Observation mode can reproduce baseline dwell survivors before the new test existed.
  if (observe && !existsSync(resolve(workspace, 'shared/test/dwell.test.ts'))) {
    for (const scenario of scenarios.filter(item => item.spec === 'shared/test/dwell.test.ts')) {
      scenario.spec = 'shared/test/stops.test.ts';
    }
  }
  const specs = new Set(scenarios.map(item => item.spec));
  const baseline = new Map();
  let blocked = false;
  for (const [index, spec] of [...specs].entries()) {
    const { result, report } = run(spec, resolve(workspace, `baseline-${index}.json`));
    if (runnerError(result) || result.status !== 0 || !report?.numPassedTests ||
        report.numFailedTests || assertions(report).some(test => test.status !== 'passed')) {
      console.error(`INVALID BASELINE: ${spec}. ${result.error?.message ?? result.stderr?.trim() ?? ''}`);
      blocked = true;
    } else {
      baseline.set(spec, inventory(report));
      console.log(`BASELINE ${spec}: ${report.numPassedTests} passed`);
    }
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
        if (runnerError(result) || inventory(report) !== baseline.get(scenario.spec) ||
            assertions(report).some(test => !['passed', 'failed'].includes(test.status))) {
          console.error(`${result.error?.code === 'ETIMEDOUT' ? 'TIMED OUT' : 'INVALID'}: ${scenario.name} (runner or test inventory changed)`);
          blocked = true;
        } else if (result.status === 0 && report?.numPassedTests > 0 && report.numFailedTests === 0) {
          survivors++;
          console.log(`SURVIVED: ${scenario.name}`);
        } else if (result.status === 1 && report?.numFailedTests > 0) {
          const failures = assertions(report).filter(test => test.status === 'failed');
          if (failures.length && failures.length === report.numFailedTests && failures.every(test =>
            scenario.expected.includes(test.title) && test.failureMessages?.length &&
            test.failureMessages.every(message => message.startsWith('AssertionError:')))) {
            console.log(`KILLED: ${scenario.name} → ${failures.map(test => test.title).join('; ')}`);
          } else {
            const timeout = failures.some(test => test.failureMessages?.some(message => /(?:test|hook) timed out/i.test(message)));
            console.error(`${timeout ? 'TIMED OUT' : 'INVALID'}: ${scenario.name} (not an expected assertion failure)`);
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
