import assert from 'node:assert/strict';
import { test } from 'node:test';
import { churchClueExample, compileAreaLookup, compileQueryPlan, parseQueryIntent, planConstraints } from '../public/query-plan.js';
import { prepareOverpassRequest, templateQuery } from '../public/query.js';
import { readOverpassResponse } from '../public/overpass.js';

const stCharlesView = [38.75, -90.55, 38.82, -90.42];
const county = { id: 1180527, name: 'Saint Charles County', bounds: [38.5342854, -90.9644517, 38.967641, -90.107739] };
const filter = (key, op, value = null, end = null) => ({ key, op, value, end });
const target = (type, ...filters) => ({ type, filters });
const plan = (targets, overrides = {}) => ({
  scope: 'viewport', place: null, targets, nearby: null, output: 'geom', limit: null, ...overrides
});
const cave = plan([target('node', filter('natural', 'equals', 'cave_entrance'))]);
const privateLookup = plan([
  target('nwr', filter('abandoned:building', 'exists')),
  target('nwr', filter('building', 'exists'), filter('abandoned', 'equals', 'yes'))
], { scope: 'area', place: 'St. Charles County, Missouri' });

test('compiles the cave example and sends numeric coordinates with one form encoding', () => {
  const compiled = compileQueryPlan(cave, stCharlesView);
  assert.equal(compiled.query, '[out:json][timeout:20];\nnode["natural"="cave_entrance"]({{bbox}});\nout geom 1000;');
  const body = new URLSearchParams({ data: prepareOverpassRequest(compiled.query, stCharlesView).query });
  assert.equal(new URLSearchParams(body.toString()).get('data'),
    '[out:json][timeout:20];\nnode["natural"="cave_entrance"](38.750000,-90.550000,38.820000,-90.420000);\nout geom 1000;');
  assert.match(templateQuery('Find cave entrances'), /node\["natural"="cave_entrance"\]/);
});

test('scope resolution uses a validated relation and preserves area-only and intersected searches', () => {
  const lookup = compileAreaLookup('St. Charles County, Missouri');
  assert.match(lookup, /Missouri.*\n[\s\S]+\.region0 map_to_area -> \.regionArea0;/);
  assert.match(lookup, /Saint Charles County.*\(area.regionArea0\);/);
  const area = compileQueryPlan(privateLookup, stCharlesView, county);
  assert.match(area.query, /rel\(id:1180527\)\["boundary"="administrative"\]->\.boundary;\n\.boundary map_to_area -> \.searchArea;/);
  assert.equal(area.query.match(/\(area.searchArea\)/g).length, 2);
  assert.doesNotMatch(area.query, /{{bbox}}|disused/);
  const intersection = compileQueryPlan({ ...privateLookup, scope: 'intersection' }, stCharlesView, county);
  assert.equal(intersection.query.match(/\(area.searchArea\)\(\{\{bbox\}\}\)/g).length, 2);
  assert.throws(() => compileQueryPlan(privateLookup, stCharlesView), /could not be resolved/);
  assert.throws(() => compileQueryPlan({ ...privateLookup, scope: 'intersection' }, [50, 1, 51, 2], county), /outside/);
});

test('expands the anchor search for proximity and uses exact inclusive address endpoints', () => {
  const nearby = {
    anchors: ['brand', 'name'].map(key => target('nwr', filter('amenity', 'equals', 'fast_food'), filter(key, 'equals', "McDonald's"))),
    distance: 0.5, unit: 'mi'
  };
  const search = plan([target('wr', filter('building', 'exists'), filter('addr:housenumber', 'number_range', '600', '700'))], { nearby });
  const { query } = compileQueryPlan(search, stCharlesView);
  assert.match(query, /\["brand"="McDonald's"\]/);
  assert.match(query, /\)->\.anchors;\nwr\["building"\]/);
  assert.match(query, /\(\{\{bbox\}\}\)\(around.anchors:804\.672\);/);
  const anchor = query.match(/\((-?[0-9.]+),(-?[0-9.]+),(-?[0-9.]+),(-?[0-9.]+)\);/).slice(1).map(Number);
  assert.ok(anchor[0] < stCharlesView[0] && anchor[1] < stCharlesView[1] &&
    anchor[2] > stCharlesView[2] && anchor[3] > stCharlesView[3]);
  const pattern = new RegExp(query.match(/\["addr:housenumber"~"([^"]+)"\]/)[1]);
  for (const address of ['600', '635', '700']) assert.ok(pattern.test(address));
  for (const address of ['599', '701', '650A', '600-700', '0600']) assert.equal(pattern.test(address), false);
  const acrossDateLine = compileQueryPlan(search, [10, 179.998, 10.01, -179.996]);
  assert.match(acrossDateLine.query, /\([0-9.]+,179\.[0-9]+,[0-9.]+,-179\.[0-9]+\);/);
});

test('chains near clues on every target and subtracts candidates matching a far clue', () => {
  const search = { ...churchClueExample, targets: [...churchClueExample.targets, target('way', filter('building', 'equals', 'church'))] };
  const { query, ranking } = compileQueryPlan(search, stCharlesView);
  assert.match(query, /way\["junction"="roundabout"\]\(38\.748651,-90\.551731,38\.821349,-90\.418269\)->\.c0;/);
  assert.match(query, /way\["waterway"="river"\]\(38\.747302,-90\.553463,38\.822698,-90\.416537\)->\.c1;/);
  assert.match(query, /way\["railway"="rail"\]\(38\.741007,-90\.561543,38\.828993,-90\.408457\)->\.c2;/);
  assert.equal(query.split('({{bbox}})(around.c0:150)(around.c1:300);').length - 1, 2);
  assert.match(query, /\)->\.hits;\nnwr\.hits\(around\.c2:1000\)->\.far2;\n\(\.hits; - \.far2;\)->\.hits;\n\.hits out geom 1000;$/);
  assert.deepEqual(ranking.map(({ name, radius }) => [name, radius]), [['c0', 150], ['c1', 300]]);
  const farOnly = compileQueryPlan({ ...search, constraints: search.constraints.slice(2), output: 'count' }, stCharlesView);
  assert.match(farOnly.query, /nwr\.hits\(around\.c0:1000\)->\.far0;/);
  assert.match(farOnly.query, /\.hits out count;$/);
  assert.deepEqual(farOnly.ranking, []);
});

test('accepts a legacy nearby plan and keeps its editor QL identical', () => {
  const nearby = { anchors: [target('way', filter('junction', 'equals', 'roundabout'))], distance: 150, unit: 'm' };
  const legacy = { ...cave, nearby };
  const { query, ranking } = compileQueryPlan(legacy, stCharlesView);
  assert.equal(query, '[out:json][timeout:20];\nway["junction"="roundabout"](38.748651,-90.551731,38.821349,-90.418269)->.anchors;\nnode["natural"="cave_entrance"]({{bbox}})(around.anchors:150);\nout geom 1000;');
  assert.deepEqual(ranking, []);
  assert.deepEqual(planConstraints(legacy), [{ ...nearby, mode: 'near' }]);
  assert.equal(compileQueryPlan({ ...legacy, constraints: [] }, stCharlesView).query, query);
});

test('validates clue count, radius, kind and anchor count', () => {
  const clue = churchClueExample.constraints[0];
  assert.throws(() => compileQueryPlan({ ...cave, constraints: Array(7).fill(clue) }, stCharlesView), /up to 6/);
  assert.throws(() => compileQueryPlan({ ...cave, constraints: [{ ...clue, distance: 30, unit: 'km' }] }, stCharlesView), /25 kilometers/);
  assert.throws(() => compileQueryPlan({ ...cave, constraints: [{ ...clue, mode: 'maybe' }] }, stCharlesView), /Near or Far/);
  assert.throws(() => compileQueryPlan({ ...cave, constraints: [{ ...clue, anchors: Array(9).fill(clue.anchors[0]) }] }, stCharlesView), /eight/);
});

test('decodes JSON once and preserves QL string, comment, and form boundaries', () => {
  const literal = 'Cafe "A" \\ // {{bbox}}';
  const value = plan([target('nwr', filter('name', 'equals', literal), filter('name:en', 'prefix', 'St.'))]);
  const received = parseQueryIntent(JSON.stringify({ status: 'query', message: null, plan: value }));
  const compiled = compileQueryPlan(received.plan, stCharlesView).query;
  assert.ok(compiled.includes(JSON.stringify(literal)));
  assert.ok(compiled.includes(JSON.stringify('^St\\.')));
  const source = '// {{bbox}} reference\n' + compiled;
  const prepared = prepareOverpassRequest(source, stCharlesView);
  assert.ok(prepared.query.includes('// {{bbox}} reference'));
  assert.ok(prepared.query.includes(JSON.stringify(literal)));
  assert.ok(prepared.query.includes('(38.750000,-90.550000,38.820000,-90.420000)'));
  assert.throws(() => prepareOverpassRequest('node({{geocodeArea:Paris}});out;', stCharlesView), /shortcuts/);
  assert.throws(() => prepareOverpassRequest('node[{{bbox}}];out;', stCharlesView), /bounding-box/);
  assert.throws(() => prepareOverpassRequest('node({{bbox}});out;', [10, 20, 10, 21]), /valid map bounds/);
  assert.equal(prepareOverpassRequest('way(123456);out geom;').usesViewport, false);
  assert.equal(prepareOverpassRequest('// note\nway(123456);\nout geom;').query, '// note\n[out:json];way(123456);\nout geom;');
  assert.throws(() => parseQueryIntent('node({{bbox}});out;'), /unreadable/);
});

test('distinguishes zero matches, partial results, syntax errors and delivery failures', async () => {
  assert.deepEqual(await readOverpassResponse(Response.json({ elements: [] })), { elements: [] });
  const incomplete = { elements: [{ id: 1, type: 'node' }], remark: 'runtime error: Query timed out' };
  assert.deepEqual(await readOverpassResponse(Response.json(incomplete)), incomplete);
  const malformed = new Response('<p><strong>Error</strong>: line 3: parse error: expected &quot;;&quot;.</p><p>Error: line 4: parse error: later error</p>', { status: 400 });
  await assert.rejects(() => readOverpassResponse(malformed), /line 3: parse error: expected ";"/);
  await assert.rejects(() => readOverpassResponse(new Response('Bad request', { status: 400 })), /HTTP 400/);
  await assert.rejects(() => readOverpassResponse(new Response('busy', { status: 429, headers: { 'Retry-After': '30' } })), /Retry in 30 seconds/);
  await assert.rejects(() => readOverpassResponse(new Response('upstream timeout', { status: 504 })), /server timed out/);
  await assert.rejects(() => readOverpassResponse(new Response('<html>proxy page</html>')), /non-JSON/);
});

test('the generation endpoint requests a typed response and keeps its key server-side', async () => {
  const { handleRequest } = await import('../worker/index.js');
  const { queryIntentSchema } = await import('../public/query-plan.js');
  const intent = { status: 'query', message: null, plan: cave };
  const apiKey = 'test-key-for-regression';
  const originalFetch = globalThis.fetch;
  const upstream = data => Response.json({ output: [{ content: [{ type: 'output_text', text: data }] }] });
  const request = () => new Request('http://atlas.test/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://atlas.test' },
    body: JSON.stringify({ prompt: 'Find caves' })
  });
  const call = () => handleRequest(request(), { OPENAI_API_KEY: apiKey });
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      assert.equal(options.headers.Authorization, `Bearer ${apiKey}`);
      assert.ok(!options.body.includes(apiKey));
      const body = JSON.parse(options.body);
      assert.equal(body.text.format.strict, true);
      assert.deepEqual(body.text.format.schema, queryIntentSchema);
      return upstream(JSON.stringify(intent));
    };
    const generated = await call();
    assert.equal(generated.status, 200);
    assert.deepEqual(await generated.json(), { intent });

    globalThis.fetch = async () => upstream('[out:json];node({{bbox}});out geom;');
    assert.equal((await call()).status, 422);
    globalThis.fetch = async () => upstream(JSON.stringify({ ...intent, message: apiKey }));
    const echo = await call();
    assert.equal(echo.status, 422);
    assert.doesNotMatch(await echo.text(), /test-key-for-regression/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('query templates understand accented and capitalized words', async () => {
  const { templateQuery } = await import('../public/query.js');
  const plain = templateQuery('Find cafes');
  assert.ok(plain);
  for (const prompt of ['Find café', 'café', 'CAFÉ', 'Find cafés', 'Find café', 'cafés.']) assert.equal(templateQuery(prompt), plain, prompt);
  assert.match(templateQuery('Find café and parks'), /amenity"="cafe"[\s\S]*leisure"="park"/);
  assert.equal(templateQuery('Find cafés in Paris'), null, 'an unsupported place still falls through');
});
