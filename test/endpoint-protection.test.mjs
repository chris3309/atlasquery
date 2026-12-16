import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest, sameOriginRequest, createRateLimiter, clientKey } from '../worker/index.js';
import { isLocalHost } from '../scripts/local-host.mjs';

const generate = headers => new Request('http://atlas.test/api/generate', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ prompt: 'Find caves' })
});

test('only same-origin browser requests may use the OpenAI key', () => {
  assert.equal(sameOriginRequest(generate({ Origin: 'http://atlas.test' })), true);
  assert.equal(sameOriginRequest(generate({ Origin: 'http://atlas.test', 'Sec-Fetch-Site': 'same-origin' })), true);
  assert.equal(sameOriginRequest(generate({})), false, 'a script that sends no Origin is refused');
  assert.equal(sameOriginRequest(generate({ Origin: 'https://evil.example' })), false);
  assert.equal(sameOriginRequest(generate({ Origin: 'null' })), false);
  assert.equal(sameOriginRequest(generate({ Origin: 'http://atlas.test', 'Sec-Fetch-Site': 'same-site' })), false);
  assert.equal(sameOriginRequest(generate({ Origin: 'http://atlas.test', 'Sec-Fetch-Site': 'cross-site' })), false);
});

test('refused requests never reach OpenAI', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const env = { OPENAI_API_KEY: 'sk-test' };
  assert.equal((await handleRequest(generate({}), env)).status, 403);
  assert.equal((await handleRequest(generate({ Origin: 'https://evil.example' }), env)).status, 403);
  assert.equal(upstream.mock.callCount(), 0);
});

test('the rate limiter allows a burst per client, then asks it to wait', () => {
  let time = 0;
  const allow = createRateLimiter({ limit: 2, windowMs: 60_000, now: () => time });
  assert.equal(allow('a'), 0);
  assert.equal(allow('a'), 0);
  assert.equal(allow('a'), 60);
  assert.equal(allow('b'), 0, 'other clients keep their own count');
  time = 45_000;
  assert.equal(allow('a'), 15);
  time = 60_000;
  assert.equal(allow('a'), 0, 'a new window starts fresh');
});

test('the rate limiter forgets the oldest client when it is full', () => {
  const allow = createRateLimiter({ limit: 1, windowMs: 60_000, maxClients: 2, now: () => 0 });
  allow('a'); allow('b'); allow('c');
  assert.equal(allow('a'), 0, 'a was dropped to make room, so it starts over');
});

test('the generation endpoint answers 429 with Retry-After once a client exceeds its limit', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ output: [] }));
  const env = { OPENAI_API_KEY: 'sk-test' };
  const headers = { Origin: 'http://atlas.test', 'CF-Connecting-IP': '203.0.113.9' };
  const statuses = [];
  for (let i = 0; i < 21; i++) statuses.push((await handleRequest(generate(headers), env)).status);
  assert.ok(statuses.slice(0, 20).every(status => status !== 429));
  const limited = await handleRequest(generate(headers), env);
  assert.equal(limited.status, 429);
  assert.match(limited.headers.get('Retry-After'), /^\d+$/);
  assert.notEqual((await handleRequest(generate({ ...headers, 'CF-Connecting-IP': '203.0.113.10' }), env)).status, 429);
});

test('only the platform client address counts, so a made-up X-Forwarded-For cannot dodge the limit', async t => {
  assert.equal(clientKey(generate({ 'CF-Connecting-IP': '203.0.113.20', 'X-Forwarded-For': '198.51.100.1' })), '203.0.113.20');
  assert.equal(clientKey(generate({ 'X-Forwarded-For': '198.51.100.1' })), 'shared');
  t.mock.method(globalThis, 'fetch', async () => Response.json({ output: [] }));
  const env = { OPENAI_API_KEY: 'sk-test' };
  const statuses = [];
  for (let i = 0; i < 21; i++) {
    statuses.push((await handleRequest(generate({ Origin: 'http://atlas.test', 'X-Forwarded-For': `198.51.100.${i}` }), env)).status);
  }
  assert.equal(statuses.at(-1), 429, 'callers without a platform address share one count');
});

test('a shared ceiling stops a script that rotates client addresses', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({ output: [] }));
  const env = { OPENAI_API_KEY: 'sk-test' };
  const before = upstream.mock.callCount();
  let limited = 0;
  for (let i = 0; i < 70; i++) {
    const response = await handleRequest(generate({ Origin: 'http://atlas.test', 'CF-Connecting-IP': `192.0.2.${i}` }), env);
    if (response.status === 429) limited++;
  }
  assert.ok(limited > 0, 'some requests are refused once the ceiling is reached');
  assert.ok(upstream.mock.callCount() - before <= 60, 'no more than 60 generations a minute reach OpenAI');
});

test('the dev server answers only requests addressed to this computer', () => {
  for (const host of ['localhost', 'localhost:4173', '127.0.0.1:4173', '[::1]:4173', 'LOCALHOST:80']) assert.equal(isLocalHost(host), true, host);
  for (const host of [undefined, '', 'evil.example:4173', 'localhost.evil.example', '127.0.0.1.nip.io', '192.168.1.5:4173', 'localhost:4173@evil'])
    assert.equal(isLocalHost(host), false, String(host));
});
