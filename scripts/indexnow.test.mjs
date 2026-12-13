import assert from 'node:assert/strict';
import { test } from 'node:test';
import { origin, runIndexNow } from './indexnow.mjs';

const revision = 'a'.repeat(40);
const key = 'b'.repeat(32);
const args = ['--submit', '--revision=' + revision, '/', '/faq', '/faq'];

function fixture({ rev = revision, keyBody = key, paths = ['/', '/faq'], status = 200, keyStatus = 200 } = {}) {
  const calls = [];
  const doc = (body, type, code = 200) => new Response(body, { status: code, headers: { 'content-type': type } });
  const fetcher = async (url, opts) => {
    calls.push({ url, opts });
    if (url === origin + '/') return doc('<meta name="campusbus-revision" content="' + rev + '">', 'text/html');
    if (url === origin + '/sitemap.xml') return doc('<urlset>' + paths.map(path => '<url><loc>' + origin + path + '</loc></url>').join('') + '</urlset>', 'application/xml');
    if (url === origin + '/' + key + '.txt') return doc(keyBody, 'text/plain; charset=UTF-8', keyStatus);
    if (url === 'https://api.indexnow.org/indexnow') return new Response(null, { status });
    assert.fail('Unexpected destination');
  };
  return { calls, run: () => runIndexNow(args, fetcher, async () => key) };
}

test('dry run is offline and deduplicates paths', async () => {
  const never = () => assert.fail('dry-run side effect');
  assert.deepEqual(await runIndexNow(['/', '/faq', '/faq'], never, never), { status: 'dry-run', urls: [origin + '/', origin + '/faq'] });
});

test('requires changed paths and refuses private URLs', async () => {
  await assert.rejects(runIndexNow(['--submit', '/']), /release SHA/);
  await assert.rejects(runIndexNow(['--submit', '--revision=' + revision]), /at least one/);
  for (const path of ['/student', '/admin/fleet', '/signup', '/api', '/demo', '/demo/admin', '//outside.test', '/faq/', '/faq?draft=1', '/faq#anchor', 'https://example.test/faq']) {
    await assert.rejects(runIndexNow([path]), /public paths only/);
  }
});

test('submits only after all production checks pass, without following redirects', async () => {
  const { calls, run } = fixture();
  assert.equal((await run()).status, 'received');
  assert.equal(calls.length, 4);
  assert.ok(calls.every(x => x.opts.redirect === 'error'));
  const { opts } = calls.at(-1);
  assert.equal(opts.method, 'POST');
  assert.deepEqual(JSON.parse(opts.body), { host: 'mycampusbus.vercel.app', key, keyLocation: origin + '/' + key + '.txt', urlList: [origin + '/', origin + '/faq'] });
});

test('wrong revision, absent or incorrect proof, and absent sitemap URL fail before POST', async () => {
  for (const config of [{ rev: 'c'.repeat(40) }, { keyBody: 'wrong-key' }, { keyStatus: 404 }, { paths: ['/'] }]) {
    const { calls, run } = fixture(config);
    await assert.rejects(run(), /expected release|expected type|does not match|live sitemap/);
    assert.ok(calls.every(x => x.opts.method !== 'POST'));
  }
});

test('distinguishes pending validation and does not retry throttle responses', async () => {
  assert.equal((await fixture({ status: 202 }).run()).status, 'key-validation-pending');
  const { calls, run } = fixture({ status: 429 });
  await assert.rejects(run(), /HTTP 429/);
  assert.equal(calls.filter(x => x.opts.method === 'POST').length, 1);
});
