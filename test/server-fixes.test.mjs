import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { churchClueExample } from '../public/query-plan.js';
import { applyWorldTags, readWorldResults } from '../public/world-search.js';
import { handleRequest, worldSearch } from '../worker/index.js';
import { createDevHandler } from '../scripts/dev-server.mjs';

// Sends a raw request target, which fetch() would normalize away.
function rawRequest(port, path) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path, headers: { Host: `localhost:${port}` } }, response => {
      let text = '';
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, text }));
    });
    request.on('error', reject);
    request.end();
  });
}

test('the dev server keeps the request on its own origin whatever the request target says', async t => {
  const seen = [];
  const worker = { fetch: async request => { seen.push(request.url); return new Response('ok'); } };
  const server = http.createServer(createDevHandler(worker, {}, 0));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const { port } = server.address();

  // A path that starts with two slashes is a path, not a host to switch to.
  assert.equal((await rawRequest(port, '//evil.example/api/generate')).status, 200);
  assert.equal(seen.pop(), `http://localhost:${port}//evil.example/api/generate`);
  assert.equal((await rawRequest(port, '/api/status?x=1')).status, 200);
  assert.equal(seen.pop(), `http://localhost:${port}/api/status?x=1`);
  // An absolute URL as the target would name another origin, so it is refused.
  assert.equal((await rawRequest(port, 'http://evil.example/api/generate')).status, 400);
  assert.equal(seen.length, 0);
});

const worldRequest = body => new Request('http://atlas.test/api/world', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://atlas.test' }, body: JSON.stringify(body)
});
const sparql = payload => new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/sparql-results+json' } });

test('a QLever answer the server cannot read is a gateway error, not a bad request', async () => {
  for (const payload of [{ results: {} }, { results: { bindings: 'none' } }]) {
    const response = await worldSearch(worldRequest({ plan: churchClueExample }), { fetchImpl: async () => sparql(payload), limiter: () => 0 });
    assert.equal(response.status, 502, JSON.stringify(payload));
    assert.match((await response.json()).error, /unexpected response/);
  }
  const count = await worldSearch(worldRequest({ plan: { ...churchClueExample, output: 'count' } }), {
    fetchImpl: async () => sparql({ results: { bindings: [{ count: { value: 'many' } }] } }), limiter: () => 0
  });
  assert.equal(count.status, 502);
  assert.throws(() => readWorldResults({}, { limit: 3 }), { status: 502 });
});

test('a malformed entry in QLever bindings is a gateway error, not a bad request with a raw TypeError', async () => {
  const osm = { type: 'uri', value: 'https://www.openstreetmap.org/node/10' };
  const malformed = [
    [null], [5], ['row'], [[]], [{ osm, centroid: null }], [{ osm: 'https://www.openstreetmap.org/node/10' }],
    [{ osm: { type: 'uri', value: 10 } }], [{ osm: { type: 'uri' } }], [{ osm }, null]
  ];
  for (const bindings of malformed) {
    const response = await worldSearch(worldRequest({ plan: churchClueExample }), {
      fetchImpl: async () => sparql({ results: { bindings } }), limiter: () => 0
    });
    assert.equal(response.status, 502, JSON.stringify(bindings));
    const { error } = await response.json();
    assert.match(error, /unexpected response/);
    assert.doesNotMatch(error, /Cannot read|TypeError/);
    assert.throws(() => readWorldResults({ results: { bindings } }, { limit: 3 }), { status: 502 });
    assert.throws(() => applyWorldTags([], { results: { bindings } }), { status: 502 });
  }
  // A malformed tag reply keeps the matches and reports the tags as missing, as any failed tag lookup does.
  const replies = [sparql({ results: { bindings: [{ osm }] } }), sparql({ results: { bindings: [null] } })];
  const response = await worldSearch(worldRequest({ plan: churchClueExample }), { fetchImpl: async () => replies.shift(), limiter: () => 0 });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.tagsMissing, true);
  assert.deepEqual(data.elements.map(item => `${item.type}/${item.id}`), ['node/10']);
});

test('a byte range that starts past the end of a DEM file is reported as unsatisfiable', async t => {
  const name = 'Copernicus_DSM_COG_10_N38_00_W091_00_DEM';
  t.mock.method(globalThis, 'fetch', async () => new Response('<Error>InvalidRange</Error>', {
    status: 416, headers: { 'Content-Range': 'bytes */45284260' }
  }));
  const response = await handleRequest(new Request(`http://atlas.test/api/dem/${name}.tif`, {
    headers: { Range: 'bytes=50000000-50000099', 'Sec-Fetch-Site': 'same-origin' }
  }), {}, () => new Response('asset'));
  assert.equal(response.status, 416);
  assert.equal(response.headers.get('Content-Range'), 'bytes */45284260');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('a DEM 416 with a missing or malformed upstream Content-Range passes no Content-Range on', async t => {
  const name = 'Copernicus_DSM_COG_10_N38_00_W091_00_DEM';
  for (const upstreamHeaders of [{ 'Content-Range': 'bytes */abc' }, { 'Content-Range': 'bytes 0-1/45284260' }, {}]) {
    const mock = t.mock.method(globalThis, 'fetch', async () => new Response('<Error>InvalidRange</Error>', {
      status: 416, headers: upstreamHeaders
    }));
    const response = await handleRequest(new Request(`http://atlas.test/api/dem/${name}.tif`, {
      headers: { Range: 'bytes=50000000-50000099', 'Sec-Fetch-Site': 'same-origin' }
    }), {}, () => new Response('asset'));
    mock.mock.restore();
    assert.equal(response.status, 416, JSON.stringify(upstreamHeaders));
    assert.equal(response.headers.get('Content-Range'), null);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
});
