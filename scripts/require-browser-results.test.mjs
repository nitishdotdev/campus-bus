import assert from 'node:assert/strict';
import test from 'node:test';
import { requireBrowserResults } from './require-browser-results.mjs';

const pass = { projectName: 'chromium', expectedStatus: 'passed', status: 'expected', results: [{ status: 'passed' }] };
const good = { stats: { expected: 1, skipped: 0, unexpected: 0, flaky: 0 }, errors: [],
  suites: [{ suites: [{ specs: [{ id: 'example', tests: [pass] }] }] }] };

test('accepts a nonempty required browser shard with no skipped or failed outcomes', () => {
  assert.equal(requireBrowserResults(good), 1);
});

test('rejects skipped, unseen, failed, retried and empty browser shards', () => {
  for (const stats of [
    { ...good.stats, skipped: 1 }, { ...good.stats, unexpected: 1 }, { ...good.stats, flaky: 1 },
    { ...good.stats, expected: 0 }, { expected: 114 }, null
  ]) {
    assert.throws(() => requireBrowserResults({ ...good, stats }), /must report/);
  }
  assert.throws(() => requireBrowserResults({ ...good, errors: [{ message: 'interrupted' }] }), /must report/);
  assert.throws(() => requireBrowserResults(undefined), /must report/);
});

test('does not count an expected failure, retry, cancellation or missing test as a pass', () => {
  for (const entry of [
    { ...pass, expectedStatus: 'failed', results: [{ status: 'failed' }] },
    { ...pass, results: [{ status: 'interrupted' }] },
    { ...pass, results: [{ status: 'failed' }, { status: 'passed' }] }
  ]) {
    assert.throws(() => requireBrowserResults({ ...good, suites: [{ specs: [{ tests: [entry] }] }] }), /actually pass/);
  }
  assert.throws(() => requireBrowserResults({ ...good, suites: [] }), /count differs/);
});

test('matches each passing test identity against the shard inventory', () => {
  assert.equal(requireBrowserResults(good, ['example:chromium']), 1);
  assert.throws(() => requireBrowserResults(good, ['different:chromium']), /differ from/);
});
