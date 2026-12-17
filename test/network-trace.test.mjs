import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  TraceStepError, applyResponse, buildGeometryQuery, buildStepQuery, canContinue, createTrace, filterChoices, formatVoltage, insideRing,
  nearStation, nextQuery, progressText, qlString, runTrace, setThroughStations, stationFromElement, stationReached, stepBudget, stopText,
  tagFilter, traceBounds, traceFurther, traceGeoJSON, traceKind, traceSeed, traceSummary, wayFilter
} from '../public/network-trace.js';
import { endpointOrder, overpassServers } from '../public/overpass.js';

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/network-trace/${name}.json`, import.meta.url), 'utf8'));
const steps = ['power-step-1', 'power-step-2', 'power-step-3'].map(fixture);
const seedLine = { type: 'way', id: 100, tags: steps[0].elements[0].tags, center: { lat: 38.6, lon: -90.29 } };
const noSleep = async () => {};

// A request function that answers each call with the next fixture and records the queries.
function scripted(answers) {
  const queries = [];
  const request = async (query, options) => {
    queries.push({ query, bounds: options.bounds });
    const answer = answers[queries.length - 1];
    if (answer instanceof Error) throw answer;
    return structuredClone(answer ?? { elements: [] });
  };
  return { queries, request };
}

test('tells the network kind and role from tags', () => {
  assert.deepEqual(traceKind({ power: 'line' }), { kind: 'power', role: 'line' });
  assert.deepEqual(traceKind({ power: 'minor_line' }), { kind: 'power', role: 'line' });
  assert.deepEqual(traceKind({ power: 'cable' }), { kind: 'power', role: 'line' });
  assert.deepEqual(traceKind({ power: 'substation' }), { kind: 'power', role: 'station' });
  assert.deepEqual(traceKind({ power: 'plant' }), { kind: 'power', role: 'station' });
  assert.deepEqual(traceKind({ power: 'tower' }), { kind: 'power', role: 'support' });
  assert.deepEqual(traceKind({ power: 'pole' }), { kind: 'power', role: 'support' });
  assert.deepEqual(traceKind({ man_made: 'pipeline', substance: 'gas' }), { kind: 'pipeline', role: 'line' });
  for (const value of ['rail', 'light_rail', 'subway', 'tram', 'narrow_gauge']) assert.equal(traceKind({ railway: value }).kind, 'railway');
  for (const value of ['river', 'stream', 'canal']) assert.equal(traceKind({ waterway: value }).kind, 'waterway');
  for (const tags of [{ railway: 'abandoned' }, { railway: 'station' }, { waterway: 'ditch' }, { power: 'generator' }, { amenity: 'cafe' }, {}, null, undefined]) {
    assert.equal(traceKind(tags), null, JSON.stringify(tags));
  }
});

test('offers a trace only from results that can start one', () => {
  assert.equal(traceSeed(seedLine).role, 'line');
  assert.equal(traceSeed({ type: 'node', id: 7, lat: 38.6, lon: -90.3, tags: { power: 'tower' } }).role, 'support');
  assert.equal(traceSeed({ type: 'relation', id: 9, tags: { type: 'waterway', waterway: 'river', name: 'Mississippi River' } }).kind, 'waterway');
  // A tower mapped as an area, a line tagged on a node, a count summary and made-up ids have no network to follow.
  assert.equal(traceSeed({ type: 'way', id: 7, tags: { power: 'tower' } }), null);
  assert.equal(traceSeed({ type: 'node', id: 7, lat: 1, lon: 1, tags: { power: 'line' } }), null);
  assert.equal(traceSeed({ type: 'count', id: 0, tags: { total: '4' } }), null);
  assert.equal(traceSeed({ type: 'way', id: -1, tags: { power: 'line' } }), null);
  assert.equal(traceSeed({ type: 'way', id: 1.5, tags: { power: 'line' } }), null);
  assert.equal(traceSeed({ type: 'node', id: 3, lat: 1, lon: 1, tags: { amenity: 'cafe' } }), null);
  const substation = traceSeed(steps[0].elements[4]);
  assert.equal(substation.role, 'station');
  assert.equal(substation.station.located, true);
  assert.equal(substation.station.ring.length, 5);
  const centerOnly = traceSeed({ type: 'way', id: 77, center: { lat: 38.6, lon: -90.2 }, tags: { power: 'substation' } });
  assert.equal(centerOnly.station.located, false);
  assert.deepEqual(centerOnly.station.point, { lat: 38.6, lon: -90.2 });
});

test('writes Overpass string literals and tag filters that cannot break out of the query', () => {
  assert.equal(qlString('Ameren Missouri'), '"Ameren Missouri"');
  assert.equal(qlString('say "hi" \\ bye'), '"say \\"hi\\" \\\\ bye"');
  assert.equal(qlString('a\nb\u0000c'), '"abc"');
  assert.equal(tagFilter('operator', 'X"];out;'), '["operator"="X\\"];out;"]');
  assert.equal(tagFilter('voltage', '345000;138000'), '[voltage~"(^|;) *(345000|138000) *(;|$)"]');
  assert.equal(tagFilter('voltage', '13.8'), '[voltage~"(^|;) *(13\\\\.8) *(;|$)"]');
  assert.equal(tagFilter('voltage', ' ; '), '');
  assert.equal(wayFilter('power'), '[power~"^(line|cable|minor_line)$"]');
  assert.equal(wayFilter('pipeline', { operator: 'Spire' }), '["man_made"="pipeline"]["operator"="Spire"]');
  assert.equal(wayFilter('waterway', { name: 'Mississippi River' }), '[waterway~"^(river|stream|canal)$"]["name"="Mississippi River"]');
  assert.equal(wayFilter('railway', { voltage: '750' }), '[railway~"^(rail|light_rail|subway|tram|narrow_gauge)$"]', 'a filter the kind does not use is left out');
});

test('builds one breadth-first step: ways sharing nodes with the frontier, minus the ways already traced', () => {
  const query = buildStepQuery({ kind: 'power', frontier: { ways: [101, 102, 101] }, exclude: [100, 101, 102], filters: { voltage: '345000' }, limit: 50 });
  const lines = query.split('\n');
  assert.equal(lines[0], '[out:json][timeout:25];');
  assert.ok(lines.includes('way(id:101,102)->.fw;'));
  assert.ok(lines.includes('node(w.fw)->.fn;'));
  assert.ok(lines.includes('(way(bn.fn)[power~"^(line|cable|minor_line)$"][voltage~"(^|;) *(345000) *(;|$)"];)->.near;'));
  assert.ok(lines.includes('way(id:100,101,102)->.seen;'));
  assert.ok(lines.includes('(.near; - .seen;)->.next;'));
  assert.ok(lines.includes('.next out geom 51;'), 'asks for one more than the limit to see a cut-off answer');
  assert.ok(lines.some(line => line.startsWith('(node(around.next:150)[power~"^(substation|plant)$"]; way(around.next:60)[power~"^(substation|plant)$"];)->.st;')));
  assert.ok(lines.includes('.st out geom 100;'));
  assert.ok(lines.includes('.sr out bb 20;'));
});

test('starts from a tower, a waterway relation or a station outline', () => {
  const tower = buildStepQuery({ kind: 'power', frontier: { nodes: [55] } });
  assert.match(tower, /node\(id:55\)->\.sn;\n\(way\(bn\.sn\)\[power~/);
  assert.match(tower, /\.near->\.next;/);
  const river = buildStepQuery({ kind: 'waterway', frontier: { relations: [12] }, filters: { name: 'Mississippi River' } });
  assert.match(river, /rel\(id:12\)->\.fr;\n(\(\.fr; rel\(r\.fr\);\);->\.fr;\n){3}\(way\(r\.fr\)\[waterway~"\^\(river\|stream\|canal\)\$"\]\["name"="Mississippi River"\];\)->\.near;/);
  assert.doesNotMatch(river, /around|out bb/, 'waterways have no stations to look for');
  const box = buildStepQuery({ kind: 'power', frontier: { boxes: [[38.5, -90.3, 38.6, -90.2]] } });
  assert.match(box, /\(way\(38\.5,-90\.3,38\.6,-90\.2\)\[power~/);
  const rail = buildStepQuery({ kind: 'railway', frontier: { ways: [5] } });
  assert.match(rail, /node\(around\.next:50\)\[railway~"\^\(station\|halt\)\$"\]->\.st;\n\.st out 100;/);
  assert.throws(() => buildStepQuery({ kind: 'power', frontier: {} }), /nothing left/);
  assert.throws(() => buildStepQuery({ kind: 'sewer', frontier: { ways: [1] } }), /Unknown/);
  assert.equal(buildGeometryQuery({ type: 'way', id: 4 }), '[out:json][timeout:25];\nway(id:4);\nout geom;');
  assert.equal(buildGeometryQuery({ type: 'relation', id: 4 }), '[out:json][timeout:25];\nrel(id:4);\nout bb;');
});

test('traces a power network step by step until nothing else connects', async () => {
  const seed = traceSeed(seedLine);
  const state = createTrace(seed);
  const { queries, request } = scripted(steps);
  const seen = [];
  const reason = await runTrace(state, { request, sleep: noSleep, onStep: ({ phase, result }) => phase === 'step' && seen.push(result.added.map(way => way.id)) });
  assert.equal(reason, 'complete');
  assert.equal(queries.length, 3);
  assert.deepEqual(seen, [[100, 101, 102, 103], [104], []]);
  // The first step starts from the seed way itself, so nothing is subtracted yet.
  assert.match(queries[0].query, /way\(id:100\)->\.fw;/);
  assert.doesNotMatch(queries[0].query, /\.seen/);
  assert.equal(queries[0].bounds, null);
  // The second step follows the four new ways and subtracts what is already traced.
  assert.match(queries[1].query, /way\(id:100,101,102,103\)->\.fw;/);
  assert.match(queries[1].query, /way\(id:100,101,102,103\)->\.seen;/);
  assert.deepEqual(queries[1].bounds.map(value => Number(value.toFixed(3))), [38.6, -90.32, 38.61, -90.26]);
  // A way the server sends again is not counted twice.
  assert.equal(state.ways.size, 5);
  assert.equal(state.ways.get(104).step, 2);
  assert.equal(state.step, 3);
  assert.equal(state.requests, 3);
  // Three lines of 0.02° of longitude (about 1.74 km each at 38.6° N) and two 0.01° spurs (about 1.11 km).
  assert.ok(Math.abs(state.length - (3 * 1740 + 2 * 1110)) < 30, String(state.length));
  assert.equal(canContinue(state), false);
  assert.equal(stopText(state), 'Done: nothing else connects that matches the trace.');
});

test('marks the substations and plants a line ends in, not those it only passes', async () => {
  const state = createTrace(traceSeed(seedLine));
  await runTrace(state, { request: scripted(steps).request, sleep: noSleep });
  const summary = traceSummary(state);
  assert.deepEqual(summary.stations.map(station => station.name), ['Test Ridge Substation', 'Riverside Plant']);
  assert.equal(summary.stations[0].step, 1);
  assert.equal(summary.stations[1].type, 'relation');
  assert.ok(!state.stations.has('way/901'), 'the line passes 70 m from this substation without ending in it');
  assert.deepEqual(summary.voltages, [{ value: '345000', count: 2 }, { value: '138000', count: 2 }, { value: '12470', count: 1 }]);
  assert.deepEqual(summary.operators, [{ value: 'Ameren Missouri', count: 3 }]);
  assert.deepEqual(summary.types, [{ value: 'line', count: 3 }, { value: 'cable', count: 1 }, { value: 'minor_line', count: 1 }]);
  assert.equal(summary.ways, 5);
});

test('checks station outlines, boxes and points', () => {
  const ring = stationFromElement(steps[0].elements[4]);
  assert.equal(insideRing({ lat: 38.6, lon: -90.26 }, ring.ring), true);
  assert.equal(insideRing({ lat: 38.6, lon: -90.258 }, ring.ring), false);
  assert.equal(nearStation({ lat: 38.6, lon: -90.2591 }, ring), true, 'about 35 m outside the fence');
  assert.equal(nearStation({ lat: 38.6, lon: -90.258 }, ring), false, 'about 130 m outside the fence');
  const plant = stationFromElement(steps[1].elements[2]);
  assert.equal(plant.ring, null);
  assert.equal(nearStation({ lat: 38.59, lon: -90.31 }, plant), true);
  const node = stationFromElement({ type: 'node', id: 3, lat: 38.6, lon: -90.2, tags: { power: 'substation' } });
  assert.equal(nearStation({ lat: 38.601, lon: -90.2 }, node), true, '110 m from a substation mapped as a point');
  assert.equal(nearStation({ lat: 38.603, lon: -90.2 }, node), false);
  const ends = [{ id: 1, geometry: [{ lat: 38.6, lon: -90.3 }, { lat: 38.6, lon: -90.26 }] }];
  assert.equal(stationReached(ring, ends), true);
  const passes = [{ id: 1, geometry: [{ lat: 38.6, lon: -90.3 }, { lat: 38.6, lon: -90.26 }, { lat: 38.6, lon: -90.2 }] }];
  assert.equal(stationReached(ring, passes), false, 'a line through a station without an end in it is not counted');
  assert.equal(stationFromElement({ type: 'way', id: 5, tags: {} }), null);
});

test('stops a round at the step limit and goes on with Trace further', async () => {
  const state = createTrace(traceSeed(seedLine), { limits: { maxSteps: 1 } });
  const { queries, request } = scripted(steps);
  assert.equal(await runTrace(state, { request, sleep: noSleep }), 'steps');
  assert.equal(queries.length, 1);
  assert.equal(progressText(state), 'Step 1 of 1 · 4 ways · 6.34 km');
  assert.equal(canContinue(state), true);
  assert.match(stopText(state), /Trace further continues/);
  assert.equal(traceFurther(state), true);
  assert.equal(state.round, 2);
  assert.equal(stepBudget(state), 2);
  assert.equal(await runTrace(state, { request, sleep: noSleep }), 'steps');
  assert.equal(state.ways.size, 5);
  traceFurther(state);
  assert.equal(await runTrace(state, { request, sleep: noSleep }), 'complete');
  assert.equal(traceFurther(state), false);
});

test('a cut-off answer keeps its frontier, so the ways left out are found later, and the hard way limit stops the trace', async () => {
  const state = createTrace(traceSeed(seedLine), { limits: { stepLimit: 2, maxWays: 3 } });
  const { queries, request } = scripted([steps[0], steps[0], steps[1]]);
  const first = nextQuery(state);
  assert.equal(first.limit, 2);
  assert.match(first.query, /\.next out geom 3;/);
  const result = applyResponse(state, await request(first.query, {}));
  assert.equal(result.truncated, true);
  assert.deepEqual(result.added.map(way => way.id), [100, 101]);
  assert.deepEqual(state.frontier.ways, [100], 'the cut-off step is asked again from the same frontier');
  assert.deepEqual(state.deferred, [100, 101], 'the ways it kept are followed once that frontier is drained');
  const second = nextQuery(state);
  assert.equal(second.limit, 1, 'only one way left under the hard limit');
  assert.match(second.query, /way\(id:100\)->\.fw;/);
  assert.match(second.query, /way\(id:100,101\)->\.seen;/, 'the ways kept from the cut-off step are subtracted');
  applyResponse(state, await request(second.query, {}));
  assert.equal(state.ways.size, 3);
  assert.equal(nextQuery(state), null);
  assert.equal(state.stopReason, 'ways');
  assert.equal(canContinue(state), false);
  assert.match(stopText(state), /limit of 3 ways/);
  assert.equal(queries.length, 2);
});

test('stops at the length limit', async () => {
  const state = createTrace(traceSeed(seedLine), { limits: { maxLength: 1000 } });
  await runTrace(state, { request: scripted(steps).request, sleep: noSleep });
  assert.equal(state.stopReason, 'length');
  assert.equal(state.step, 1);
});

test('an error or a cut-short Overpass answer leaves the trace as it was, and the step can be tried again', async () => {
  const state = createTrace(traceSeed(seedLine));
  const busy = Object.assign(new Error('Overpass is rate limiting requests. Retry in 30 seconds.'), { retryable: true });
  const { queries, request } = scripted([steps[0], busy, { elements: [steps[1].elements[0]], remark: 'runtime error: Query timed out in "query" at line 6 after 26 seconds.' }, steps[1], steps[2]]);
  await assert.rejects(runTrace(state, { request, sleep: noSleep }), /rate limiting/);
  assert.equal(state.ways.size, 4);
  state.stopReason = 'error';
  assert.equal(canContinue(state), true);
  assert.equal(traceFurther(state), true);
  await assert.rejects(runTrace(state, { request, sleep: noSleep }), error => error instanceof TraceStepError && /ran out of time/.test(error.message));
  assert.equal(state.ways.size, 4, 'the partial answer was not used');
  assert.deepEqual(state.frontier.ways, [100, 101, 102, 103]);
  state.stopReason = 'error';
  traceFurther(state);
  assert.equal(await runTrace(state, { request, sleep: noSleep }), 'complete');
  assert.equal(state.ways.size, 5);
  assert.equal(queries[1].query, queries[2].query);
  assert.equal(queries[2].query, queries[3].query);
});

test('stopping aborts the request in flight and keeps the trace', async () => {
  const state = createTrace(traceSeed(seedLine));
  const controller = new AbortController();
  const request = async (query, { signal }) => {
    if (state.step === 1) {
      controller.abort();
      throw signal.reason;
    }
    return structuredClone(steps[0]);
  };
  await assert.rejects(runTrace(state, { request, signal: controller.signal, sleep: noSleep }), error => error.name === 'AbortError');
  assert.equal(state.ways.size, 4);
  state.stopReason = 'stopped';
  assert.equal(canContinue(state), true);
});

test('traces out of a substation from the lines that end inside it, and drops lines that only cross its box', async () => {
  const seed = traceSeed(steps[0].elements[4]);
  const state = createTrace(seed);
  const crossing = { type: 'way', id: 300, nodes: [31, 32], geometry: [{ lat: 38.5992, lon: -90.2615 }, { lat: 38.5992, lon: -90.25 }], tags: { power: 'line' } };
  const inside = { type: 'way', id: 301, nodes: [5, 33], geometry: [{ lat: 38.6, lon: -90.26 }, { lat: 38.62, lon: -90.26 }], tags: { power: 'line', voltage: '138000' } };
  const { queries, request } = scripted([{ elements: [crossing, inside] }, { elements: [] }]);
  assert.equal(await runTrace(state, { request, sleep: noSleep }), 'complete');
  assert.match(queries[0].query, /\(way\(38\.598961,-90\.26119,38\.601039,-90\.25881\)\[power~"\^\(line\|cable\|minor_line\)\$"\];\)->\.near;/);
  assert.deepEqual([...state.ways.keys()], [301]);
  assert.equal(state.stations.get('way/900').start, true);
  assert.match(queries[1].query, /way\(id:301\)->\.fw;/);
  assert.doesNotMatch(queries[1].query, /way\(38\./, 'the start station is searched once');
});

test('fetches a station outline first when the result had only its center', async () => {
  const seed = traceSeed({ type: 'way', id: 900, center: { lat: 38.6, lon: -90.26 }, tags: { power: 'substation' } });
  const state = createTrace(seed);
  const { queries, request } = scripted([steps[0], { elements: [] }]);
  await runTrace(state, { request, sleep: noSleep });
  assert.equal(queries[0].query, buildGeometryQuery({ type: 'way', id: 900 }));
  assert.match(queries[1].query, /\(way\(38\.598961,-90\.26119,38\.601039,-90\.25881\)/);
  assert.equal(state.seed.station.located, true);
  assert.equal(state.requests, 2);
  assert.equal(state.step, 1, 'the outline fetch is not a trace step');
});

test('can continue through the substations a line ends in', async () => {
  const state = createTrace(traceSeed(seedLine), { throughStations: true });
  const { queries, request } = scripted([steps[0], { elements: [] }, { elements: [] }]);
  await runTrace(state, { request, sleep: noSleep });
  assert.match(queries[1].query, /way\(id:100,101,102,103\)->\.fw;/);
  assert.match(queries[1].query, /way\(38\.598961,-90\.26119,38\.601039,-90\.25881\)\[power~/, 'the reached substation is searched for lines leaving it');
  assert.equal(queries.length, 2);

  const later = createTrace(traceSeed(seedLine));
  const scriptedLater = scripted([steps[0], { elements: [] }, { elements: [] }]);
  await runTrace(later, { request: scriptedLater.request, sleep: noSleep });
  assert.equal(later.stopReason, 'complete');
  assert.equal(setThroughStations(later, true), 1);
  assert.equal(canContinue(later), true);
  traceFurther(later);
  await runTrace(later, { request: scriptedLater.request, sleep: noSleep });
  assert.match(scriptedLater.queries[2].query, /way\(38\.598961,-90\.26119,38\.601039,-90\.25881\)/);
  assert.equal(setThroughStations(createTrace(traceSeed({ type: 'way', id: 1, tags: { waterway: 'river' } })), true), 0, 'only power traces pass through stations');
});

test('railway traces note the stations on the tracks', async () => {
  const seed = traceSeed({ type: 'way', id: 1, tags: { railway: 'light_rail', name: 'MetroLink Red Line' } });
  const state = createTrace(seed, { filters: { name: 'MetroLink Red Line' } });
  const track = { type: 'way', id: 1, nodes: [10, 11, 12], geometry: [{ lat: 38.62, lon: -90.2 }, { lat: 38.63, lon: -90.21 }, { lat: 38.64, lon: -90.22 }], tags: { railway: 'light_rail', name: 'MetroLink Red Line' } };
  const station = { type: 'node', id: 11, lat: 38.63, lon: -90.21, tags: { railway: 'station', name: 'Grand' } };
  const elsewhere = { type: 'node', id: 99, lat: 38.7, lon: -90.4, tags: { railway: 'station', name: 'Far' } };
  const { queries, request } = scripted([{ elements: [track, station, elsewhere] }]);
  await runTrace(state, { request, sleep: noSleep });
  assert.match(queries[0].query, /\["name"="MetroLink Red Line"\]/);
  assert.deepEqual(traceSummary(state).stations.map(entry => entry.name), ['Grand']);
});

test('offers same-voltage, operator and name filters from the seed’s own tags', () => {
  assert.deepEqual(filterChoices(traceSeed(seedLine)).map(choice => [choice.key, choice.shown]), [['voltage', '345 kV'], ['operator', 'Ameren Missouri']]);
  assert.deepEqual(filterChoices(traceSeed({ type: 'way', id: 3, tags: { waterway: 'river', name: 'Missouri River' } })).map(choice => choice.key), ['name']);
  assert.deepEqual(filterChoices(traceSeed({ type: 'node', id: 3, lat: 1, lon: 1, tags: { power: 'pole' } })), []);
  assert.equal(formatVoltage('345000;138000'), '345 kV, 138 kV');
  assert.equal(formatVoltage('13800'), '13.8 kV');
  assert.equal(formatVoltage('600'), '600 V');
  assert.equal(formatVoltage('medium'), 'medium');
});

test('exports the trace as GeoJSON lines and station points', async () => {
  const state = createTrace(traceSeed(seedLine), { filters: { operator: 'Ameren Missouri' } });
  await runTrace(state, { request: scripted(steps).request, sleep: noSleep });
  const data = traceGeoJSON(state);
  assert.equal(data.type, 'FeatureCollection');
  assert.equal(data.features.filter(feature => feature.geometry.type === 'LineString').length, 5);
  assert.equal(data.features.filter(feature => feature.properties.station).length, 2);
  const first = data.features[0];
  assert.deepEqual(first.geometry.coordinates[0], [-90.3, 38.6]);
  assert.equal(first.properties.osm_id, 100);
  assert.equal(first.properties.trace_step, 1);
  assert.ok(first.properties.length_m > 800);
  assert.deepEqual(data.trace.filters, { operator: 'Ameren Missouri' });
  assert.equal(data.trace.stop, 'complete');
  assert.match(data.attribution, /OpenStreetMap contributors/);
  assert.deepEqual(traceBounds(state).map(value => Number(value.toFixed(2))), [38.59, -90.32, 38.61, -90.26]);
  const fresh = createTrace(traceSeed(seedLine), { origin: [38.6, -90.29] });
  assert.deepEqual(traceBounds(fresh).map(value => Number(value.toFixed(2))), [38.59, -90.3, 38.61, -90.28]);
  assert.equal(endpointOrder({ bounds: traceBounds(fresh) })[0], overpassServers.north.url, 'the first step of a trace in St. Louis goes to the North America server');
  assert.equal(traceBounds(createTrace(traceSeed(seedLine))), null);
});

// A stand-in Overpass server for a made-up network: it answers a step query with the ways that share a
// node with the frontier ways, minus the subtracted ways, sorted by id and cut at the query's output cap.
function simulatedServer(network) {
  const answers = [];
  const listed = (query, name) => (query.match(new RegExp(`way\\(id:([\\d,]+)\\)->\\.${name};`))?.[1].split(',').map(Number)) ?? [];
  const request = async query => {
    const frontier = new Set(listed(query, 'fw'));
    const seen = new Set(listed(query, 'seen'));
    const cap = Number(query.match(/\.next out geom (\d+);/)[1]);
    const nodes = new Set(network.filter(way => frontier.has(way.id)).flatMap(way => way.nodes));
    const elements = network
      .filter(way => !seen.has(way.id) && way.nodes.some(node => nodes.has(node)))
      .sort((a, b) => a.id - b.id)
      .slice(0, cap)
      .map(way => ({ type: 'way', id: way.id, nodes: way.nodes, tags: { power: 'line' }, geometry: way.nodes.map(node => ({ lat: 38 + node * 0.001, lon: -90 })) }));
    answers.push({ frontier: [...frontier], seen: [...seen], ids: elements.map(element => element.id) });
    return { elements };
  };
  return { answers, request };
}

test('every traced way is subtracted, so cut-off steps never get known ways back and their frontier does not grow', async () => {
  // Way 1 ends at node 2, where ten lines 10–19 start; each of those leads on to one more line, 20–29.
  const network = [{ id: 1, nodes: [1, 2] }];
  for (let index = 0; index < 10; index++) {
    network.push({ id: 10 + index, nodes: [2, 100 + index] }, { id: 20 + index, nodes: [100 + index, 200 + index] });
  }
  const state = createTrace(traceSeed({ type: 'way', id: 1, tags: { power: 'line' } }), { limits: { stepLimit: 3, maxSteps: 20 } });
  const { answers, request } = simulatedServer(network);
  const added = [];
  assert.equal(await runTrace(state, { request, sleep: noSleep, onStep: ({ phase, result }) => phase === 'step' && added.push(result.added.map(way => way.id)) }), 'complete');
  assert.equal(state.ways.size, 21, 'nothing was lost to the cut-offs');
  const traced = new Set();
  for (const [index, answer] of answers.entries()) {
    assert.deepEqual(answer.seen.sort((a, b) => a - b), [...traced].sort((a, b) => a - b), `step ${index + 1} subtracts every traced way`);
    assert.ok(answer.ids.every(id => !traced.has(id)), `step ${index + 1} returned only new ways`);
    for (const id of added[index]) traced.add(id);
  }
  // Steps 1–4 drain way 1's neighbors three at a time from the same one-way frontier; step 5 follows the
  // eleven ways found, 5–8 drain their neighbors, and step 9 finds nothing more.
  assert.deepEqual(answers.map(answer => answer.frontier.length), [1, 1, 1, 1, 11, 11, 11, 11, 10]);
  assert.deepEqual(added, [[1, 10, 11], [12, 13, 14], [15, 16, 17], [18, 19], [20, 21, 22], [23, 24, 25], [26, 27, 28], [29], []]);
  assert.equal(state.truncated, true);
});

test('a cut-off answer counts only new ways, and one that adds nothing is not asked again', () => {
  const state = createTrace(traceSeed(seedLine), { limits: { stepLimit: 2 } });
  nextQuery(state);
  applyResponse(state, { elements: steps[0].elements.slice(0, 2) });
  assert.deepEqual([...state.ways.keys()], [100, 101]);
  // The server sends the two known ways again and two new ones: that is not a cut-off answer.
  nextQuery(state);
  const repeat = applyResponse(state, { elements: steps[0].elements.slice(0, 4) });
  assert.equal(repeat.truncated, false);
  assert.deepEqual(repeat.added.map(way => way.id), [102, 103]);
  assert.deepEqual(state.frontier.ways, [102, 103]);
  // Three new ways that all only cross a station's box are cut off, but none is kept, so the step ends.
  const station = createTrace(traceSeed(steps[0].elements[4]), { limits: { stepLimit: 2 } });
  nextQuery(station);
  const crossing = [300, 301, 302].map(id => ({ type: 'way', id, nodes: [id * 10, id * 10 + 1], geometry: [{ lat: 38.5992, lon: -90.2615 }, { lat: 38.5992, lon: -90.25 }], tags: { power: 'line' } }));
  const none = applyResponse(station, { elements: crossing });
  assert.equal(none.truncated, false);
  assert.equal(nextQuery(station), null);
  assert.equal(station.stopReason, 'complete');
});

test('a waterway relation of relations reaches its ways, and stays in the frontier while its step is cut off', async () => {
  const seed = traceSeed({ type: 'relation', id: 9, tags: { type: 'waterway', waterway: 'river', name: 'Test River' } });
  const state = createTrace(seed, { filters: { name: 'Test River' }, limits: { stepLimit: 2 } });
  const river = (id, nodes) => ({ type: 'way', id, nodes, geometry: nodes.map(node => ({ lat: 38 + node * 0.001, lon: -90 })), tags: { waterway: 'river', name: 'Test River' } });
  const { queries, request } = scripted([
    { elements: [river(1, [1, 2]), river(2, [2, 3]), river(3, [3, 4])] },
    { elements: [river(3, [3, 4])] },
    { elements: [] }
  ]);
  assert.equal(await runTrace(state, { request, sleep: noSleep }), 'complete');
  assert.match(queries[0].query, /rel\(id:9\)->\.fr;\n\(\.fr; rel\(r\.fr\);\);->\.fr;/, 'child relations are added before their ways are asked for');
  assert.match(queries[1].query, /rel\(id:9\)->\.fr;/, 'the cut-off step asks the relation again');
  assert.match(queries[1].query, /way\(id:1,2\)->\.seen;/);
  assert.match(queries[2].query, /way\(id:1,2,3\)->\.fw;/);
  assert.doesNotMatch(queries[2].query, /rel\(id:9\)/);
  assert.deepEqual([...state.ways.keys()], [1, 2, 3]);
});

test('an outline fetched first returns the start station, so its marker is drawn', async () => {
  const state = createTrace(traceSeed({ type: 'way', id: 900, center: { lat: 38.6, lon: -90.26 }, tags: { power: 'substation' } }));
  const results = [];
  await runTrace(state, { request: scripted([steps[0], { elements: [] }]).request, sleep: noSleep, onStep: ({ phase, result }) => phase === 'step' && results.push(result) });
  assert.deepEqual(results[0].added, []);
  assert.equal(results[0].stations.length, 1);
  assert.equal(results[0].stations[0].key, 'way/900');
  assert.equal(results[0].stations[0].start, true);
  assert.equal(results[0].stations[0], state.stations.get('way/900'));
});

test('railway traces count a station node beside the tracks within 50 m', async () => {
  const state = createTrace(traceSeed({ type: 'way', id: 1, tags: { railway: 'rail' } }));
  // A straight 1.7 km track with nodes only at its ends; the stations stand beside its middle.
  const track = { type: 'way', id: 1, nodes: [10, 11], geometry: [{ lat: 38.63, lon: -90.2 }, { lat: 38.63, lon: -90.22 }], tags: { railway: 'rail' } };
  const beside = { type: 'node', id: 50, lat: 38.63 + 30 / 110574, lon: -90.21, tags: { railway: 'station', name: 'Beside' } };
  const across = { type: 'node', id: 51, lat: 38.63 - 80 / 110574, lon: -90.21, tags: { railway: 'halt', name: 'Across the road' } };
  await runTrace(state, { request: scripted([{ elements: [track, beside, across] }]).request, sleep: noSleep });
  assert.deepEqual(traceSummary(state).stations.map(entry => entry.name), ['Beside']);
  assert.equal(stationReached(stationFromElement(across), [track], 'railway'), false);
});

test('a station found before any line reaches it is marked on the step that reaches it', () => {
  const state = createTrace(traceSeed(seedLine));
  nextQuery(state);
  // Step 1 traces way 100 only, and returns the substation that way 101 will end in.
  applyResponse(state, { elements: [steps[0].elements[0], steps[0].elements[4]] });
  assert.equal(state.stations.size, 0);
  assert.equal(state.candidates.has('way/900'), true);
  nextQuery(state);
  // Step 2 returns no stations, but its new way ends inside the one already fetched.
  const result = applyResponse(state, { elements: [steps[0].elements[1]] });
  assert.deepEqual(result.stations.map(station => station.key), ['way/900']);
  assert.equal(state.stations.get('way/900').step, 2);
});
