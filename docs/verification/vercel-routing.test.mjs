/* Dependency-free contract for the project routing table, not an emulation of Vercel. */
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const root = new URL('../../', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');
const { routes } = JSON.parse(read('client/vercel.json'));
const select = (path) => routes.find(r => r.src && !r.continue && new RegExp('^(?:' + r.src + ')$').test(path));
test('public routes and same-origin API retain precedence', () => {
  assert.equal(select('/').dest, '/index.html');
  for (const p of ['about','contact','privacy','terms','how-it-works']) assert.equal(select('/'+p).dest,'/$1.html');
  for (const p of ['/api','/api/ready']) assert.match(select(p).dest,/^\/api\/proxy/);
  assert.ok(routes.findIndex(x => x.handle === 'filesystem') < routes.indexOf(select('/missing')));
  assert.equal(select('/assets/missing.js').status,404);
});
test('every declared account and dashboard deep link resolves to the non-indexable shell', () => {
  const app = read('client/src/App.tsx');
  const paths = [...app.matchAll(/<Route path="([^"]+)"/g)].map(m => m[1]);
  let parent = '', count = 0;
  for (const p of paths) {
    if (p === '*') continue;
    if (p.startsWith('/')) parent=p;
    if (!/^\/(student|driver|admin|choose-role|signin|signup|account\/password)$/.test(parent)) continue;
    const url = (p.startsWith('/') ? p : parent + '/' + p).replace(':id','example-route-id');
    for (const path of [url,url+'/']) {
      assert.equal(select(path)?.dest,'/app.html',path);
      assert.equal(select(path)?.headers['X-Robots-Tag'],'noindex',path);
    }
    count++;
  }
  assert.ok(count>=30,'route inventory unexpectedly shrank');
});
test('unknown paths have explicit HTTP 404 and an accessible no-JS recovery link', () => {
  for(const p of ['/missing-page','/driver/missing-page','/student/buses/two/three','/signin/missing-page']) {
    assert.equal(select(p)?.status,404,p);assert.equal(select(p)?.dest,'/404.html',p);
    assert.equal(select(p)?.headers['X-Robots-Tag'],'noindex',p);
  }
  const html = read('client/public/404.html');
  assert.match(html,/<main>/);assert.match(html,/<h1>Page not found<\/h1>/);
  assert.match(html,/<a href="\/">/);assert.match(html,/content="noindex"/);assert.doesNotMatch(html,/<script\b/i);
});
