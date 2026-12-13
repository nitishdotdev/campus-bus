// Regression tests for scripts/wait-for-render.sh. They run the real script against a local HTTP
// server that imitates a Render free-tier cold start (a slow first answer) and a service that never wakes.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = resolve(dirname(fileURLToPath(import.meta.url)), 'wait-for-render.sh');

// A git repository whose refs/heads/main is the release commit, so `git ls-remote origin` succeeds.
function releaseRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'wait-for-render-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'release');
  git('remote', 'add', 'origin', dir);
  return { dir, sha: git('rev-parse', 'HEAD'), advance: () =>
    git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'new release') };
}

// `respond(requestNumber)` returns { delayMs, status, revision, body }.
async function withServer(respond, run) {
  let requests = 0;
  const server = createServer((req, res) => {
    requests += 1;
    const { delayMs = 0, status = 200, revision, body } = respond(requests);
    setTimeout(() => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...(revision ? { 'x-campusbus-revision': revision } : {}) });
      res.end(body ?? JSON.stringify({ status: status === 200 ? 'ready' : 'unavailable' }));
    }, delayMs);
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  try {
    return await run(`http://127.0.0.1:${server.address().port}`, () => requests);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
}

// Asynchronous on purpose: the HTTP server in this process must keep answering while bash runs.
function runScript({ repo, origin, attempts, requestTimeout, retryDelay }) {
  return new Promise((resolveRun) => {
    execFile(
      'bash',
      [script, String(attempts)],
      {
        cwd: repo.dir,
        encoding: 'utf8',
        timeout: 60_000,
        env: {
          PATH: process.env.PATH,
          RELEASE_SHA: repo.sha,
          RENDER_ORIGIN: origin,
          RENDER_REQUEST_TIMEOUT_S: String(requestTimeout),
          RENDER_RETRY_DELAY_S: String(retryDelay)
        }
      },
      (error, stdout, stderr) => {
        resolveRun({ status: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout, stderr });
      }
    );
  });
}

test('a cold start that answers after the request timeout is retried and then passes', async () => {
  const repo = releaseRepo();
  await withServer(
    (n) => (n === 1 ? { delayMs: 2500, revision: repo.sha } : { delayMs: 0, revision: repo.sha }),
    async (origin, requests) => {
      // The first request exceeds the 1-second timeout, the way Render's first request does after idling.
      const result = await runScript({ repo, origin, attempts: 4, requestTimeout: 1, retryDelay: 0 });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, new RegExp(`Render is ready at ${repo.sha}`));
      assert.ok(requests() >= 2, 'the script retried after the first timed-out request');
    }
  );
});

test('a single attempt is not enough for a cold start, so the old one-attempt call fails', async () => {
  const repo = releaseRepo();
  await withServer(
    (n) => (n === 1 ? { delayMs: 2500, revision: repo.sha } : { delayMs: 0, revision: repo.sha }),
    async (origin) => {
      const result = await runScript({ repo, origin, attempts: 1, requestTimeout: 1, retryDelay: 0 });
      assert.notEqual(result.status, 0);
      assert.match(result.stdout, /readiness request failed/);
    }
  );
});

test('a service that never reports the release fails after exactly the bounded number of attempts', async () => {
  const repo = releaseRepo();
  await withServer(
    () => ({ delayMs: 0, status: 503, revision: 'f'.repeat(40) }),
    async (origin, requests) => {
      const result = await runScript({ repo, origin, attempts: 3, requestTimeout: 2, retryDelay: 0 });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /did not report HTTP 200/);
      assert.equal(requests(), 3);
    }
  );
});

test('a ready service on a different revision is not accepted as the release', async () => {
  const repo = releaseRepo();
  await withServer(
    () => ({ delayMs: 0, status: 200, revision: '0'.repeat(40) }),
    async (origin) => {
      const result = await runScript({ repo, origin, attempts: 2, requestTimeout: 2, retryDelay: 0 });
      assert.notEqual(result.status, 0);
    }
  );
});

test('the attempt count must be a positive integer', () => {
  const repo = releaseRepo();
  const result = spawnSync('bash', [script, '0'], {
    cwd: repo.dir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, RELEASE_SHA: repo.sha, RENDER_ORIGIN: 'http://127.0.0.1:9' }
  });
  assert.notEqual(result.status, 0);
});

for (const [reason, response] of [
  ['HTTP 503', { status: 503, body: '{"status":"ready"}' }],
  ['redirect', { status: 302, body: '{"status":"ready"}' }],
  ['pending migrations', { body: '{"status":"not_ready","reason":"migrations_pending"}' }],
  ['HTML fallback', { body: '<html>not the API</html>' }]
]) {
  test(`a matching revision cannot override ${reason}`, async () => {
    const repo = releaseRepo();
    await withServer(() => ({ revision: repo.sha, ...response }), async (origin, requests) => {
      const result = await runScript({ repo, origin, attempts: 1, requestTimeout: 2, retryDelay: 0 });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /did not report HTTP 200/);
      assert.equal(requests(), 1);
    });
  });
}

test('a release superseded while waiting for readiness cannot proceed', async () => {
  const repo = releaseRepo();
  await withServer(() => {
    repo.advance();
    return { revision: repo.sha };
  }, async (origin, requests) => {
    const result = await runScript({ repo, origin, attempts: 2, requestTimeout: 2, retryDelay: 0 });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /superseded by main/);
    assert.equal(requests(), 1);
  });
});
