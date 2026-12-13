import assert from 'node:assert/strict';
import test from 'node:test';
import { requestRenderRelease } from './render-release.mjs';

const revision = 'a'.repeat(40);
const serviceId = 'srv-testfixture';
const hook = 'https://api.render.com/deploy/srv-testfixture?key=fixture-only';
const origin = 'https://render-fixture.example';
const settings = { mode: 'workflow', revision, serviceId, hook, origin };

test('native mode never accesses a hook or even reads the endpoint', async () => {
  const fetchImpl = () => assert.fail('Unexpected request');
  assert.equal(await requestRenderRelease({ fetchImpl }), 'native');
});

test('an exact ready revision skips the request', async () => {
  const calls = [];
  const result = await requestRenderRelease({ ...settings, fetchImpl: async (url) => {
    calls.push(url.href);
    return Response.json({ status: 'ready' }, { status: 200, headers: { 'x-campusbus-revision': revision } });
  } });
  assert.equal(result, 'already-ready');
  assert.deepEqual(calls, [origin + '/api/ready']);
});

test('previous healthy revision triggers exactly one POST pinned to the intended SHA', async () => {
  const calls = [];
  const result = await requestRenderRelease({ ...settings, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return calls.length === 1
      ? new Response(null, { status: 200, headers: { 'x-campusbus-revision': 'b'.repeat(40) } })
      : new Response(null, { status: 202 });
  } });
  assert.equal(result, 'requested');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.method, 'POST');
  assert.equal(calls[1].options.redirect, 'error');
  assert.equal(calls[1].url.origin + calls[1].url.pathname, 'https://api.render.com/deploy/' + serviceId);
  assert.equal(calls[1].url.searchParams.get('ref'), revision);
  assert.equal(calls[1].url.searchParams.get('key'), 'fixture-only');
});

test('invalid configuration fails before any network access', async () => {
  for (const change of [
    { mode: 'unknown' }, { revision: 'main' }, { hook: '' },
    { hook: hook.replace('srv-testfixture', 'srv-otherfixture') },
    { hook: hook.replace('api.render.com', 'hooks.example') },
    { hook: hook + '&ref=main' }, { hook: hook + '&key=second' },
    { origin: '' }, { origin: 'http://render-fixture.example' }
  ]) {
    let calls = 0;
    await assert.rejects(requestRenderRelease({ ...settings, ...change, fetchImpl: async () => {
      calls++;
      return new Response(null, { status: 500 });
    } }), error => !error.message.includes('fixture-only'));
    assert.equal(calls, 0);
  }
});

test('Render HTTP rejection is actionable but does not expose response body or credentials', async () => {
  const result = requestRenderRelease({ ...settings, fetchImpl: async (_url, options) =>
    options.method === 'POST' ? new Response(hook, { status: 409 }) : new Response(null, { status: 503 })
  });
  await assert.rejects(result, error => /HTTP 409/.test(error.message) && !error.message.includes('fixture-only'));
});

test('ambiguous hook timeout is not retried and the error never includes hook credentials', async () => {
  let posts = 0;
  const result = requestRenderRelease({ ...settings, fetchImpl: async (_url, options) => {
    if (options.method !== 'POST') throw new Error('Readiness connection unavailable');
    posts++;
    throw new Error(hook);
  } });
  await assert.rejects(result, error => /outcome unknown/.test(error.message) && !error.message.includes('fixture-only'));
  assert.equal(posts, 1);
});
