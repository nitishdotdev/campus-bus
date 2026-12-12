import assert from 'node:assert/strict';
import test from 'node:test';
import { isUnpublishedSourceMap } from './source-map-policy.mjs';

const branded = '<!doctype html><title>CampusBus</title><h1>Page not found</h1>';
const leaked = JSON.stringify({ version: 3, sources: ['src/App.tsx'], sourcesContent: ['source'], mappings: 'AAAA' });
const cases = [
  ['empty edge denial', 403, 'text/plain', '', branded, true],
  ['single LF edge denial', 403, 'text/plain; charset=utf-8', '\n', branded, true],
  ['single CRLF edge denial', 403, 'text/plain', '\r\n', branded, true],
  ['empty 404', 404, undefined, '', branded, true],
  ['known branded 404', 404, 'text/html; charset=utf-8', branded, branded, true],
  ['successful empty response', 200, 'text/plain', '', branded, false],
  ['successful JSON source map', 200, 'application/json', leaked, branded, false],
  ['partial asset response', 206, 'application/json', leaked, branded, false],
  ['redirect', 302, undefined, '', branded, false],
  ['server error', 500, undefined, '', branded, false],
  ['wrong MIME on 403', 403, 'text/html', '', branded, false],
  ['missing MIME on 403', 403, undefined, '', branded, false],
  ['arbitrary 403 text', 403, 'text/plain', 'unexpected contents', branded, false],
  ['leaked source map on 403', 403, 'text/plain', leaked, branded, false],
  ['leaked source map on 404', 404, 'application/json', leaked, branded, false],
  ['arbitrary 404 text', 404, 'text/plain', 'unexpected contents', branded, false],
  ['unrecognized 404 HTML', 404, 'text/html', '<p>missing</p>', branded, false],
  ['branded response with extra content', 404, 'text/html', branded + leaked, branded, false],
  ['404 without a verified reference', 404, 'text/html', branded, null, false]
];
for (const [name, status, contentType, body, reference, expected] of cases) {
  test(name, async () => {
    const headers = contentType ? { 'content-type': contentType } : {};
    const response = new Response(body === '' ? null : body, { status, headers });
    assert.equal(await isUnpublishedSourceMap(response, reference), expected);
  });
}
