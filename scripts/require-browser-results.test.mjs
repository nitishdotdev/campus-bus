import assert from 'node:assert/strict';
import test from 'node:test';
import { requireBrowserResults } from './require-browser-results.mjs';

const good = { stats: { expected: 114, skipped: 0, unexpected: 0, flaky: 0 }, errors: [] };

test('accepts a nonempty required browser shard with no skipped or failed outcomes', () => {
  assert.equal(requireBrowserResults(good), 114);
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
