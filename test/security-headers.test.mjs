import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleRequest, securityHeaders } from '../worker/index.js';

const page = () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' } });

test('pages and files carry the security headers and keep their own', async () => {
  const response = await handleRequest(new Request('http://atlas.test/'), {}, () => page());
  for (const [name, value] of Object.entries(securityHeaders)) assert.equal(response.headers.get(name), value, name);
  assert.equal(response.headers.get('Content-Type'), 'text/html; charset=utf-8');
  assert.equal(response.headers.get('Cache-Control'), 'no-cache');
  assert.equal(await response.text(), '<!doctype html>');
  const missing = await handleRequest(new Request('http://atlas.test/nope.js'), {}, () => new Response('Not found', { status: 404 }));
  assert.equal(missing.status, 404);
  assert.ok(missing.headers.get('Content-Security-Policy'));
});

test('the policy blocks framing, plugins and other sites\' scripts but allows MapLibre\'s blob workers', () => {
  const policy = Object.fromEntries(securityHeaders['Content-Security-Policy'].split('; ').map(part => {
    const [name, ...values] = part.split(' ');
    return [name, values];
  }));
  assert.deepEqual(policy['script-src'], ["'self'"]);
  assert.deepEqual(policy['worker-src'], ["'self'", 'blob:']);
  assert.deepEqual(policy['frame-ancestors'], ["'none'"]);
  assert.deepEqual(policy['object-src'], ["'none'"]);
  assert.equal(policy['default-src'], undefined, 'tile, Overpass and imagery hosts are not restricted');
});

test('the page has no inline scripts or event handlers that the policy would block', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const [, attributes] of html.matchAll(/<script\b([^>]*)>/g)) assert.match(attributes, /\bsrc="\/[^"]+"/, 'every script is a file from this Site');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'no inline event handlers');
  assert.doesNotMatch(html, /javascript:/i);
});
