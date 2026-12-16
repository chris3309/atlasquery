import test from 'node:test';
import assert from 'node:assert/strict';
import { churchClueExample } from '../public/query-plan.js';
import {
  applyWorldTags, compileTagQuery, compileWorldQuery, qleverEndpoints, readQleverResponse, readWktPoint,
  readWorldResults, requestQlever, runWorldSearch, worldResultCap
} from '../public/world-search.js';
import { describeWorldRun, readWorldReply } from '../public/world-client.js';
import { worldSearch } from '../worker/index.js';

const key = name => `<https://www.openstreetmap.org/wiki/Key:${name}>`;
const select = (type, filters) => ({ type, filters: filters.map(([k, op, value = null, end = null]) => ({ key: k, op, value, end })) });
const plan = (targets, constraints = [], extra = {}) => ({
  scope: 'viewport', place: null, nearby: null, output: 'geom', limit: null, targets, constraints, ...extra
});
const sparqlJson = bindings => new Response(JSON.stringify({ head: { vars: [] }, results: { bindings } }), {
  status: 200, headers: { 'Content-Type': 'application/sparql-results+json' }
});
const uri = value => ({ type: 'uri', value });
const literal = value => ({ type: 'literal', value });

test('tag filters become triples on the candidate, matching Overpass semantics', () => {
  const { query } = compileWorldQuery(plan([select('node', [
    ['amenity', 'equals', 'cafe'],
    ['wheelchair', 'exists'],
    ['addr:street', 'prefix', 'Main'],
    ['cuisine', 'not_equals', 'pizza'],
    ['name', 'missing'],
    ['addr:housenumber', 'number_range', '10', '12']
  ])]));
  assert.match(query, /\?osm a osm:node \./);
  assert.ok(query.includes(`?osm ${key('amenity')} "cafe" .`));
  assert.match(query, new RegExp(`\\?osm ${key('wheelchair').replace(/[.:/]/g, '\\$&')} \\?value\\d+ \\.`));
  assert.match(query, /FILTER\(STRSTARTS\(\?value\d+, "Main"\)\)/);
  assert.ok(query.includes(`FILTER NOT EXISTS { ?osm ${key('cuisine')} "pizza" . }`), 'a different value or no key at all both match');
  assert.match(query, /FILTER NOT EXISTS \{ \?osm <https:\/\/www\.openstreetmap\.org\/wiki\/Key:name> \?value\d+ \. \}/);
  assert.match(query, /VALUES \?value\d+ \{ "10" "11" "12" \}/);
  assert.ok(query.indexOf('FILTER NOT EXISTS') > query.indexOf('"cafe"'), 'exclusions follow the positive filters');
});

test('element types and alternatives', () => {
  const { query } = compileWorldQuery(plan([select('nw', [['tourism', 'equals', 'museum']]), select('nwr', [['historic', 'equals', 'castle']])]));
  assert.match(query, /\{ VALUES \?type\d+ \{ osm:node osm:way \} \?osm a \?type\d+ \. .*"museum" \. \} UNION \{ \?osm .*"castle" \. \}/);
  assert.doesNotMatch(query, /osm:relation/);
  assert.match(compileWorldQuery(plan([select('relation', [['type', 'equals', 'route']])])).query, /\?osm a osm:relation \./);
  assert.match(compileWorldQuery(plan([select('way', [['highway', 'equals', 'primary']])])).query, /\?osm a osm:way \./);
});

test('quotes and backslashes in values cannot end the SPARQL string', () => {
  const { query } = compileWorldQuery(plan([select('nwr', [['name', 'equals', 'Joe\'s "Bar" \\ } UNION {']])]));
  assert.ok(query.includes(String.raw`"Joe's \"Bar\" \\ } UNION {"`));
});

test('near clues become spatial joins ranked by clue fit; far clues remove candidates', () => {
  const { query, limit, ranked } = compileWorldQuery(churchClueExample);
  assert.equal(limit, worldResultCap);
  assert.equal(ranked, true);
  assert.equal((query.match(/qlss:algorithm qlss:libspatialjoin/g) ?? []).length, 3);
  assert.equal((query.match(/qlss:joinType qlss:within-dist/g) ?? []).length, 3);
  assert.match(query, /qlss:maxDistance 150 ;/);
  assert.match(query, /qlss:maxDistance 300 ;/);
  assert.match(query, /qlss:maxDistance 1000 ;/, 'kilometers are converted to meters');
  assert.match(query, /SELECT \?osm \(MIN\(\?distance0\) AS \?d0\)/);
  assert.match(query, /MINUS \{ SELECT DISTINCT \?osm WHERE \{/);
  assert.doesNotMatch(query, /\?distance2/, 'a far clue needs no distance');
  assert.ok(query.includes(`?anchor1 a osm:way . ?anchor1 ${key('waterway')} "river" .`));
  assert.match(query, /BIND\(\(\(\(1 - \?d0 \/ 150\) \+ \(1 - \?d1 \/ 300\)\) \/ 2\) AS \?fit\)/);
  assert.match(query, /ORDER BY DESC\(\?fit\)\nLIMIT 1001$/, 'one extra row shows the cap was reached');
  assert.match(query, /OPTIONAL \{ \?osm geo:hasCentroid\/geo:asWKT \?centroid \. \}/);
});

test('fractional distances round up to whole meters for QLever', () => {
  const { query } = compileWorldQuery(plan([select('nwr', [['amenity', 'equals', 'cafe']])],
    [{ anchors: [select('nwr', [['amenity', 'equals', 'library']])], distance: 0.1, unit: 'mi', mode: 'near' }]));
  assert.match(query, /qlss:maxDistance 161 ;/);
  assert.match(query, /\(1 - \?d0 \/ 160\.9344\)/);
});

test('a search without near clues is unranked; a limit and a count are honored', () => {
  const unranked = compileWorldQuery(plan([select('nwr', [['amenity', 'equals', 'cafe']])], [], { limit: 25 }));
  assert.equal(unranked.ranked, false);
  assert.equal(unranked.limit, 25);
  assert.doesNotMatch(unranked.query, /ORDER BY|qlss:algorithm/);
  assert.match(unranked.query, /LIMIT 26$/);
  const count = compileWorldQuery(plan([select('nwr', [['amenity', 'equals', 'cafe']])], [], { output: 'count' }));
  assert.equal(count.limit, null);
  assert.match(count.query, /SELECT \(COUNT\(DISTINCT \?osm\) AS \?count\)/);
  assert.doesNotMatch(count.query, /LIMIT|OPTIONAL/);
});

test('the place and map scope of a plan are ignored, and invalid plans are refused', () => {
  const named = compileWorldQuery({ ...churchClueExample, scope: 'area', place: 'Namur, Belgium' });
  assert.equal(named.query, compileWorldQuery(churchClueExample).query);
  assert.throws(() => compileWorldQuery(plan([])), /feature/);
  assert.throws(() => compileWorldQuery(plan([select('nwr', [['bad key', 'equals', 'x']])])), /unsupported/);
  assert.throws(() => compileWorldQuery(plan([select('nwr', [['amenity', 'equals', 'cafe']])],
    [{ anchors: [select('nwr', [['amenity', 'equals', 'library']])], distance: 30, unit: 'km', mode: 'near' }])), /25 kilometers/);
});

test('WKT points read as latitude and longitude', () => {
  assert.deepEqual(readWktPoint('POINT(4.91 50.26)'), { lat: 50.26, lon: 4.91 });
  assert.deepEqual(readWktPoint(' point ( -122.5 37.75 ) '), { lat: 37.75, lon: -122.5 });
  assert.equal(readWktPoint('POINT(200 10)'), null);
  assert.equal(readWktPoint('LINESTRING(0 0, 1 1)'), null);
  assert.equal(readWktPoint(undefined), null);
});

test('QLever rows become Overpass-style elements with clue fit scores', () => {
  const compiled = { limit: 2, ranked: true };
  const result = readWorldResults({ results: { bindings: [
    { osm: uri('https://www.openstreetmap.org/node/10'), centroid: literal('POINT(4.9 50.2)'), fit: literal('0.75') },
    { osm: uri('https://www.openstreetmap.org/node/10'), centroid: literal('POINT(4.9 50.2)'), fit: literal('0.75') },
    { osm: uri('https://example.com/node/11'), fit: literal('0.7') },
    { osm: uri('https://www.openstreetmap.org/way/12'), centroid: literal('POINT(5 51)'), fit: literal('1.2') },
    { osm: uri('https://www.openstreetmap.org/relation/13'), fit: literal('0.1') }
  ] } }, compiled);
  assert.equal(result.truncated, true, 'more rows than the limit means the cap was reached');
  assert.deepEqual(result.elements, [
    { type: 'node', id: 10, lat: 50.2, lon: 4.9, tags: {} },
    { type: 'way', id: 12, center: { lat: 51, lon: 5 }, tags: {} }
  ]);
  assert.deepEqual(result.scores, { 'node/10': 75, 'way/12': 100 });
  const unranked = readWorldResults({ results: { bindings: [{ osm: uri('https://www.openstreetmap.org/relation/13') }] } }, { limit: 5, ranked: false });
  assert.deepEqual(unranked, { elements: [{ type: 'relation', id: 13, tags: {} }], scores: {}, truncated: false });
});

test('a count becomes an Overpass count element', () => {
  const result = readWorldResults({ results: { bindings: [{ count: literal('48213') }] } }, { limit: null });
  assert.deepEqual(result.elements, [{ type: 'count', id: 0, tags: { total: '48213' } }]);
  assert.throws(() => readWorldResults({ results: { bindings: [] } }, { limit: null }), /count/);
  assert.throws(() => readWorldResults({}, { limit: 3 }), /unexpected/);
});

test('tags are fetched for the returned elements only and attached to them', () => {
  const query = compileTagQuery(['node/10', 'way/12']);
  assert.match(query, /VALUES \?osm \{ <https:\/\/www\.openstreetmap\.org\/node\/10> <https:\/\/www\.openstreetmap\.org\/way\/12> \}/);
  const elements = applyWorldTags([{ type: 'node', id: 10, tags: {} }, { type: 'way', id: 12, tags: {} }], { results: { bindings: [
    { osm: uri('https://www.openstreetmap.org/node/10'), key: uri('https://www.openstreetmap.org/wiki/Key:name'), value: literal('St. Mary') },
    { osm: uri('https://www.openstreetmap.org/node/10'), key: uri('https://www.openstreetmap.org/wiki/Key:addr:city'), value: literal('Dinant') },
    { osm: uri('https://www.openstreetmap.org/node/10'), key: uri('https://example.com/other'), value: literal('x') }
  ] } });
  assert.deepEqual(elements[0].tags, { name: 'St. Mary', 'addr:city': 'Dinant' });
  assert.deepEqual(elements[1].tags, {});
});

test('QLever answers are sorted into search errors and server trouble', async () => {
  const error = (status, body) => readQleverResponse(new Response(body, { status }));
  await assert.rejects(error(400, JSON.stringify({ exception: 'Invalid SPARQL query: unexpected token', status: 'ERROR' })),
    { status: 422, retryable: false, message: /could not run this search: Invalid SPARQL query/ });
  await assert.rejects(error(500, JSON.stringify({ exception: 'Operation timed out after 30s' })), { status: 504, retryable: false, message: /took too long/ });
  await assert.rejects(error(503, '<html>Service Unavailable</html>'), { status: 502, retryable: true, message: /down or busy \(HTTP 503\)\. Map view search still works/ });
  await assert.rejects(error(200, '<html>maintenance</html>'), { status: 502, retryable: true });
  await assert.rejects(error(429, ''), { status: 503, message: /limiting requests/ });
});

test('requests go to the second address only when the first cannot answer', async () => {
  const calls = [];
  const down = async url => {
    calls.push(url);
    if (calls.length === 1) throw new TypeError('fetch failed');
    return sparqlJson([]);
  };
  await requestQlever('SELECT 1', { fetchImpl: down });
  assert.deepEqual(calls, qleverEndpoints);

  calls.length = 0;
  const badQuery = async url => {
    calls.push(url);
    return new Response(JSON.stringify({ exception: 'Parse error' }), { status: 400 });
  };
  await assert.rejects(requestQlever('SELECT', { fetchImpl: badQuery }), { status: 422 });
  assert.equal(calls.length, 1, 'a broken search is not sent twice');

  calls.length = 0;
  const slow = async url => {
    calls.push(url);
    throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  };
  await assert.rejects(requestQlever('SELECT 1', { fetchImpl: slow }), { status: 504, message: /didn’t answer within 50 seconds/ });
  assert.equal(calls.length, 1, 'a slow search is not sent twice');

  const unreachable = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(requestQlever('SELECT 1', { fetchImpl: unreachable }), { status: 502, message: /could not be reached/ });
});

test('requests ask for SPARQL JSON with a form-encoded query', async () => {
  let sent;
  await requestQlever('SELECT ?x WHERE { ?x ?y "a b" }', { fetchImpl: async (url, init) => { sent = { url, init }; return sparqlJson([]); } });
  assert.equal(sent.url, qleverEndpoints[0]);
  assert.equal(sent.init.method, 'POST');
  assert.equal(sent.init.headers.Accept, 'application/sparql-results+json');
  assert.equal(new URLSearchParams(sent.init.body).get('query'), 'SELECT ?x WHERE { ?x ?y "a b" }');
});

test('a whole world search fetches matches, then their tags, and keeps the matches if tags fail', async () => {
  const queries = [];
  const answers = [
    sparqlJson([{ osm: uri('https://www.openstreetmap.org/node/10'), centroid: literal('POINT(4.9 50.2)'), fit: literal('0.5') }]),
    sparqlJson([{ osm: uri('https://www.openstreetmap.org/node/10'), key: uri('https://www.openstreetmap.org/wiki/Key:name'), value: literal('Chapel') }])
  ];
  const fetchImpl = async (url, init) => {
    queries.push(new URLSearchParams(init.body).get('query'));
    return answers.shift();
  };
  const result = await runWorldSearch(churchClueExample, { fetchImpl });
  assert.equal(queries.length, 2);
  assert.match(queries[1], /VALUES \?osm/);
  assert.deepEqual(result.elements, [{ type: 'node', id: 10, lat: 50.2, lon: 4.9, tags: { name: 'Chapel' } }]);
  assert.deepEqual(result.scores, { 'node/10': 50 });
  assert.equal(result.tagsMissing, false);
  assert.equal(result.limit, worldResultCap);

  const failingTags = [sparqlJson([{ osm: uri('https://www.openstreetmap.org/node/10') }]), new Response('', { status: 503 }), new Response('', { status: 503 })];
  const partial = await runWorldSearch(churchClueExample, { fetchImpl: async () => failingTags.shift() });
  assert.equal(partial.elements.length, 1);
  assert.equal(partial.tagsMissing, true);
});

const worldRequest = (body, headers = { Origin: 'http://atlas.test' }) => new Request('http://atlas.test/api/world', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
});
const allow = () => 0;

test('the world endpoint takes clue plans from this workspace only and never raw SPARQL', async () => {
  let upstream = 0;
  const fetchImpl = async () => { upstream++; return sparqlJson([]); };
  assert.equal((await worldSearch(worldRequest({ plan: churchClueExample }, {}), { fetchImpl, limiter: allow })).status, 403);
  assert.equal((await worldSearch(worldRequest({ plan: churchClueExample }, { Origin: 'https://evil.example' }), { fetchImpl, limiter: allow })).status, 403);
  const raw = await worldSearch(worldRequest({ query: 'SELECT * WHERE { ?s ?p ?o }' }), { fetchImpl, limiter: allow });
  assert.equal(raw.status, 400);
  const invalid = await worldSearch(worldRequest({ plan: { targets: 'SELECT * WHERE { ?s ?p ?o }' } }), { fetchImpl, limiter: allow });
  assert.equal(invalid.status, 400);
  assert.equal(upstream, 0, 'refused requests never reach QLever');
  const get = await worldSearch(new Request('http://atlas.test/api/world'), { fetchImpl, limiter: allow });
  assert.equal(get.status, 405);
});

test('the world endpoint is rate limited and reports QLever trouble with its status', async () => {
  const limited = await worldSearch(worldRequest({ plan: churchClueExample }), { fetchImpl: async () => sparqlJson([]), limiter: () => 30 });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '30');

  const down = await worldSearch(worldRequest({ plan: churchClueExample }), { fetchImpl: async () => new Response('', { status: 502 }), limiter: allow });
  assert.equal(down.status, 502);
  assert.match((await down.json()).error, /Map view search still works/);

  const ok = await worldSearch(worldRequest({ plan: churchClueExample }), { fetchImpl: async () => sparqlJson([]), limiter: allow });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { elements: [], scores: {}, truncated: false, tagsMissing: false, limit: worldResultCap });
});

test('the browser reads the reply and words the status line', async () => {
  const reply = await readWorldReply(Response.json({
    elements: [{ type: 'node', id: 1, lat: 1, lon: 2, tags: {} }], scores: { 'node/1': 80, 'bad key': 3, 'way/2': 'x' }, truncated: true, tagsMissing: false, limit: 1
  }));
  assert.deepEqual([...reply.scores], [['node/1', 80]]);
  assert.match(describeWorldRun(reply, 1).message, /more than 1 matches worldwide, so only the 1 that fit the clues best are shown/);
  await assert.rejects(readWorldReply(Response.json({ error: 'QLever’s public server is down or busy (HTTP 503).' }, { status: 502 })), /down or busy/);
  await assert.rejects(readWorldReply(new Response('<html>', { status: 500 })), /HTTP 500\)\. Map view search still works/);

  const none = describeWorldRun({ elements: [], scores: new Map(), truncated: false, tagsMissing: false }, 0);
  assert.match(none.message, /Nothing in OpenStreetMap matches/);
  const counted = describeWorldRun({ elements: [{ type: 'count', id: 0, tags: { total: '5' } }], scores: new Map() }, 5);
  assert.match(counted.message, /counted 5 matches worldwide/);
  const untagged = describeWorldRun({ elements: [{ type: 'node', id: 1 }], scores: new Map(), tagsMissing: true }, 1);
  assert.match(untagged.message, /found 1 match worldwide\. QLever didn’t return their tags/);
});
