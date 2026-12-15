import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endpointOrder, isServerFault, readOverpassResponse, requestOverpass } from '../public/overpass.js';

const downRemark = 'runtime error: open64: 2 No such file or directory /opt/osm/db//osm3s_osm_base Unix_Socket::7';
const stLouis = [38.55, -90.35, 38.7, -90.15];
const regional = 'https://ovp.dresel.systems/api-na/interpreter';
const global = 'https://overpass.private.coffee/api/interpreter';
const main = 'https://overpass-api.de/api/interpreter';
const cafes = { elements: [{ type: 'node', id: 1, lat: 38.6, lon: -90.2, tags: { amenity: 'cafe' } }] };

// A down server answers [out:json] queries with HTTP 200, no elements and the error in "remark".
const down = () => Response.json({ version: 0.6, elements: [], remark: downRemark });

function fakeFetch(answers) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, data: options.body.get('data') });
    const answer = answers[url];
    if (answer instanceof Error) throw answer;
    return answer();
  };
  return { calls, fetchImpl };
}

test('recognizes a down server’s database error, not query errors or timeouts', () => {
  assert.equal(isServerFault(downRemark), true);
  assert.equal(isServerFault('runtime error: open64: 2 No such file or directory /osm3s_v0.7.62_osm_base Dispatcher_Client::1'), true);
  assert.equal(isServerFault('runtime error: Query timed out in "query" at line 2 after 21 seconds.'), false);
  assert.equal(isServerFault('runtime error: Query run out of memory using about 2048 MB of RAM.'), false);
  assert.equal(isServerFault('line 2: parse error: Unknown type "nwrr"'), false);
  assert.equal(isServerFault(undefined), false);
});

test('a JSON or HTML database error from one server can be retried on another', async () => {
  for (const response of [
    down(),
    Response.json({ remark: downRemark }),
    new Response(`<p><strong>Error</strong>: ${downRemark}</p>`, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    new Response(`<p><strong>Error</strong>: ${downRemark}</p>`, { status: 504, headers: { 'Content-Type': 'text/html' } })
  ]) {
    await assert.rejects(() => readOverpassResponse(response), error => {
      assert.equal(error.retryable, true);
      assert.equal(error.serverFault, true);
      assert.match(error.message, /could not reach its map database[\s\S]*osm3s_osm_base/);
      return true;
    });
  }
  // Zero matches and partial results are still answers, not server failures.
  assert.deepEqual(await readOverpassResponse(Response.json({ elements: [] })), { elements: [] });
  const partial = { elements: [{ type: 'node', id: 2 }], remark: downRemark };
  assert.deepEqual(await readOverpassResponse(Response.json(partial)), partial);
});

test('Automatic tries the regional server, the global server, then overpass-api.de', () => {
  assert.deepEqual(endpointOrder({ bounds: stLouis }), [regional, global, main]);
  assert.deepEqual(endpointOrder({ bounds: [48, 2, 49, 3] }), [global, main]);
  assert.deepEqual(endpointOrder(), [global, main]);
  assert.deepEqual(endpointOrder({ bounds: stLouis, history: true }), [main], 'only overpass-api.de keeps history');
  assert.deepEqual(endpointOrder({ choice: 'north', bounds: stLouis }), [regional], 'a server picked by hand is used alone');
  assert.deepEqual(endpointOrder({ choice: 'unknown' }), [global, main]);
});

test('the cafe query moves on from a down server and returns the next server’s results', async () => {
  const query = '[out:json][timeout:20];\nnwr["amenity"="cafe"](38.550000,-90.350000,38.700000,-90.150000);\nout center 1000;';
  const { calls, fetchImpl } = fakeFetch({ [regional]: down, [global]: () => Response.json(cafes), [main]: () => assert.fail('not needed') });
  const fallbacks = [];
  const result = await requestOverpass(query, [regional, global, main], {
    signal: new AbortController().signal,
    fetchImpl,
    onFallback: (next, from) => fallbacks.push([from, next])
  });
  assert.deepEqual(result, cafes);
  assert.deepEqual(calls.map(call => call.url), [regional, global]);
  assert.ok(calls.every(call => call.data === query), 'every server gets the same query');
  assert.deepEqual(fallbacks, [[regional, global]]);
});

test('rate limits and network failures also move on, down to the last server', async () => {
  const { calls, fetchImpl } = fakeFetch({
    [regional]: new TypeError('Failed to fetch'),
    [global]: () => new Response('busy', { status: 429 }),
    [main]: () => Response.json(cafes)
  });
  assert.deepEqual(await requestOverpass('out;', [regional, global, main], { fetchImpl }), cafes);
  assert.deepEqual(calls.map(call => call.url), [regional, global, main]);
});

test('when every server is down, the error names the database problem and the other server', async () => {
  const { calls, fetchImpl } = fakeFetch({ [global]: down, [main]: down });
  await assert.rejects(() => requestOverpass('out;', [global, main], { fetchImpl }), error => {
    assert.equal(error.serverFault, true);
    assert.equal(error.server, 'overpass-api.de');
    assert.match(error.message, /^The Overpass server could not reach its map database, so it ran no query\. runtime error: open64/);
    assert.match(error.message, /overpass\.private\.coffee could not reach its map database either\.$/);
    return true;
  });
  assert.equal(calls.length, 2);
});

test('query errors and a cancel stop without trying other servers', async () => {
  const parse = () => new Response('<p><strong>Error</strong>: line 1: parse error: Unknown type "nwrr"</p>', { status: 400 });
  const rejected = fakeFetch({ [global]: parse, [main]: () => assert.fail('a query error is not retried') });
  await assert.rejects(() => requestOverpass('nwrr;', [global, main], { fetchImpl: rejected.fetchImpl }), /rejected the query/);
  assert.equal(rejected.calls.length, 1);

  const controller = new AbortController();
  const canceled = fakeFetch({
    [global]: () => {
      controller.abort();
      return down();
    },
    [main]: () => assert.fail('a canceled run is not retried')
  });
  await assert.rejects(() => requestOverpass('out;', [global, main], { signal: controller.signal, fetchImpl: canceled.fetchImpl }), /map database/);
  assert.equal(canceled.calls.length, 1);
});
