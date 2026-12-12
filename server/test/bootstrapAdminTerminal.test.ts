import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const server = fileURLToPath(new URL('../', import.meta.url));
const bootstrap = ['--import', 'tsx', 'src/cli/bootstrap-admin.ts',
  '--email', 'test@campusbus.test', '--name', 'Synthetic User', '--college-slug', 'synthetic'];
const syntheticPassword = 'X8m-Only';
const env = {
  PATH: process.env.PATH,
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test'
};

test('no-TTY bootstrap requires an explicit environment password', () => {
  const child = spawnSync(process.execPath, bootstrap, { cwd: server, env, encoding: 'utf8', input: '', timeout: 10_000 });
  expect(child.error).toBeUndefined();
  expect(child.status).toBe(1);
  expect(child.stderr).toContain('Set BOOTSTRAP_ADMIN_PASSWORD or run interactively.');
  expect(child.stdout).not.toContain('Admin password:');
});

test('explicit environment password goes to the same pre-connection validation without a prompt', () => {
  const child = spawnSync(process.execPath, bootstrap, {
    cwd: server, env: { ...env, BOOTSTRAP_ADMIN_PASSWORD: syntheticPassword },
    encoding: 'utf8', input: '', timeout: 10_000
  });
  expect(child.error).toBeUndefined();
  expect(child.status).toBe(1);
  expect(child.stderr).toContain('Password must be at least');
  expect(child.stdout).not.toContain('Admin password:');
  expect(child.stdout + child.stderr).not.toContain(syntheticPassword);
});

// Linux CI supplies Python and PTYs. Keep the portable noninteractive checks on every OS.
test.skipIf(process.platform !== 'linux').each(['mask', 'interrupt', 'eof'])(
  'bootstrap terminal protects input and fails safely before connecting (%s)', (mode) => {
    const child = spawnSync('python3', ['test/fixtures/bootstrap-admin-pty.py', mode, process.execPath], {
      cwd: server, env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 16_000
    });
    expect(child.error).toBeUndefined();
    expect(child.stderr).toBe('');
    expect(child.status).toBe(0);
  }
);
