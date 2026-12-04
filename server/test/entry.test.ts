import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isEntrypoint } from '../src/lib/entry.js';

// Regression: the old guard silently skipped start/migrate/seed when the path had a space.
describe('isEntrypoint', () => {
  it('matches a module whose path contains spaces', () => {
    const file = path.resolve('/tmp/space test/server/src/cli/migrate.ts');
    expect(isEntrypoint(pathToFileURL(file).href, file)).toBe(true);
  });

  it('matches paths with characters that URLs encode', () => {
    const file = path.resolve('/tmp/a#b%c/index.js');
    expect(isEntrypoint(pathToFileURL(file).href, file)).toBe(true);
  });

  it('does not match a different module', () => {
    const self = path.resolve('/app/dist/index.js');
    const other = path.resolve('/app/dist/cli/seed.js');
    expect(isEntrypoint(pathToFileURL(self).href, other)).toBe(false);
  });

  it('is false when there is no argv path (e.g. imported by tests or a REPL)', () => {
    expect(isEntrypoint('file:///app/dist/index.js', undefined)).toBe(false);
  });
});
