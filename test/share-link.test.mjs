import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildShareHash, encodeSharedPlan, legacyBasemap, parseShareHash, readSharedPlan, shareablePlan, shareBasemaps } from '../public/share-link.js';
import { churchClueExample } from '../public/query-plan.js';

// The latest time machine day allowed is the viewer's own day, so these checks run on UTC days.
process.env.TZ = 'UTC';
const now = new Date('2026-12-15T12:00:00Z');
const parse = hash => parseShareHash(hash, { now });

const query = '// Cafés & "tea" + more\n[out:json][timeout:20];\nnwr["amenity"="cafe"]({{bbox}});\nout geom;';
const view = { lat: 37.770512345, lng: -122.433, zoom: 13.4 };
const fullState = {
  basemap: 'wayback',
  wayback: 31144,
  daily: { layer: 'VIIRS_SNPP_CorrectedReflectance_TrueColor', day: '2024-05-01' },
  timeMachine: { mode: 'since', day: '2020-02-29' },
  fire: { sensor: 'modis', day: 'today' },
  heat: true,
  pin: { lat: 38.627003, lng: -90.199404 },
  world: false
};
const withHash = entries => '#' + new URLSearchParams({ q: query, map: '13/37.77051/-122.43300', ...entries }).toString();

test('round-trips a query and map view through the URL hash', () => {
  const hash = buildShareHash(query, view);
  assert.match(hash, /^#q=.+&map=13%2F37\.77051%2F-122\.43300$/);
  assert.deepEqual(parse(hash), { query, clues: null, world: false, view: { lat: 37.77051, lng: -122.433, zoom: 13 }, state: null });
});

test('round-trips the whole view: basemap, Wayback release, time machine, fire, heatmap and marked point', () => {
  const shared = parse(buildShareHash(query, view, fullState));
  assert.equal(shared.query, query);
  assert.deepEqual(shared.state, {
    basemap: 'wayback', wayback: 31144, daily: null,
    timeMachine: { mode: 'since', day: '2020-02-29' },
    fire: { sensor: 'modis', day: 'today' },
    heat: true,
    pin: { lat: 38.627, lng: -90.1994 }
  });
});

test('round-trips Daily satellite layer and day, and following the time machine', () => {
  const picked = parse(buildShareHash(query, view, { ...fullState, basemap: 'daily' }));
  assert.deepEqual(picked.state.daily, { layer: 'VIIRS_SNPP_CorrectedReflectance_TrueColor', day: '2024-05-01' });
  assert.equal(picked.state.wayback, 'auto');
  const following = buildShareHash(query, view, { ...fullState, basemap: 'daily', daily: { layer: 'MODIS_Terra_CorrectedReflectance_TrueColor', day: null } });
  assert.match(following, /&d=modis&/);
  assert.deepEqual(parse(following).state.daily, { layer: 'MODIS_Terra_CorrectedReflectance_TrueColor', day: null });
});

test('a full view leaves out what is off or default, and reads those as off', () => {
  const hash = buildShareHash(query, view, {
    basemap: 'dark', wayback: 'auto', daily: { layer: 'MODIS_Terra_CorrectedReflectance_TrueColor', day: null },
    timeMachine: null, fire: null, heat: false, pin: null, world: false
  });
  assert.equal(hash.split('&').length, 4);
  assert.match(hash, /&b=dark&h=0$/);
  assert.deepEqual(parse(hash).state, { basemap: 'dark', wayback: 'auto', daily: null, timeMachine: null, fire: null, heat: false, pin: null });
});

test('a fire overlay that follows the time machine is just its sensor', () => {
  const hash = buildShareHash(query, view, { ...fullState, fire: { sensor: 'viirs-snpp', day: 'follow' } });
  assert.match(hash, /&f=viirs-snpp&/);
  assert.deepEqual(parse(hash).state.fire, { sensor: 'viirs-snpp', day: 'follow' });
});

test('round-trips a clue search in map view and in whole world mode, without the query', () => {
  const mapView = buildShareHash('ignored', view, { ...fullState, world: false }, churchClueExample);
  assert.doesNotMatch(mapView, /[#&]q=|&s=/);
  const shared = parse(mapView);
  assert.equal(shared.query, null);
  assert.equal(shared.world, false);
  assert.deepEqual(shared.clues, churchClueExample);

  const world = parse(buildShareHash('ignored', view, { ...fullState, world: true }, churchClueExample));
  assert.equal(world.world, true);
  assert.deepEqual(world.clues, churchClueExample);
});

test('opens older links with only the query and map view, leaving the rest of the view alone', () => {
  const old = '#q=' + encodeURIComponent(query) + '&map=' + encodeURIComponent('12/38.62700/-90.19940');
  assert.deepEqual(parse(old), { query, clues: null, world: false, view: { lat: 38.627, lng: -90.1994, zoom: 12 }, state: null });
  const only = '#' + new URLSearchParams({ q: query }).toString();
  assert.deepEqual(parse(only), { query, clues: null, world: false, view: null, state: null });
  // Without a basemap a link is an older one, so stray view keys are not applied.
  assert.equal(parse(withHash({ f: 'modis', h: '1' })).state, null);
  // s=world without clues does nothing.
  assert.equal(parse(withHash({ s: 'world' })).world, false);
});

test('keeps the query when the map view is missing or out of range', () => {
  const bad = '#' + new URLSearchParams({ q: query, map: '40/95/10' }).toString();
  assert.equal(parse(bad).view, null);
  for (const map of ['13/abc/1', '1/0/0', '13/0', '13.5/0/0', '13/0/181']) {
    assert.equal(parse(withHash({ map })).view, null, map);
  }
});

test('an old Satellite link opens Wayback, following the time machine', () => {
  const old = parse(withHash({ b: 'satellite', wb: '12345', tm: 'asof/2020-05-01' }));
  assert.equal(old.state.basemap, 'wayback');
  assert.equal(old.state.wayback, 'auto', 'an old Satellite link never picked a release');
  assert.deepEqual(old.state.timeMachine, { mode: 'asof', day: '2020-05-01' });
  assert.equal(parse(withHash({ b: 'satellite' })).state.wayback, 'auto');
  assert.ok(!shareBasemaps.includes('satellite'));
  assert.equal(legacyBasemap('satellite'), 'wayback');
  for (const name of shareBasemaps) assert.equal(legacyBasemap(name), name);
});

test('ignores each malformed view value, keeping the others and the current setting for it', () => {
  const shared = parse(withHash({
    b: 'sepia', wb: '-3', d: 'landsat/2020-01-01', tm: 'asof/2011-01-01', f: 'goes/today', h: 'yes', p: '91/0'
  }));
  assert.equal(shared.query, query);
  assert.deepEqual(shared.state, {});

  const others = parse(withHash({ b: 'dark', wb: '1e3', tm: 'never/2020-01-01', f: 'modis/tomorrow', p: '10/20/30', h: '1' }));
  assert.deepEqual(others.state, { basemap: 'dark', daily: null, heat: true });

  assert.equal(parse(withHash({ b: 'light', tm: 'asof/2026-12-16' })).state.timeMachine, undefined, 'future date');
  assert.equal(parse(withHash({ b: 'light', tm: 'asof/2021-02-30' })).state.timeMachine, undefined, 'impossible date');
  assert.equal(parse(withHash({ b: 'light', tm: 'asof/2021-02-03/x' })).state.timeMachine, undefined);
  assert.equal(parse(withHash({ b: 'light', p: 'NaN/1' })).state.pin, undefined);
  assert.equal(parse(withHash({ b: 'light', p: '' })).state.pin, undefined);
  // A Daily satellite day that is not a real date follows the time machine on the same layer.
  assert.deepEqual(parse(withHash({ b: 'daily', d: 'viirs/2023-02-30' })).state.daily,
    { layer: 'VIIRS_SNPP_CorrectedReflectance_TrueColor', day: null });
});

const raw = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

test('packs a clue plan into a short base64url value', () => {
  const encoded = encodeSharedPlan(churchClueExample);
  assert.match(encoded, /^[\w-]+$/);
  assert.ok(encoded.length < 360, `${encoded.length} characters`);
  assert.deepEqual(readSharedPlan(encoded), churchClueExample);
  const nearby = { ...churchClueExample, scope: 'area', place: 'St. Louis, Missouri', limit: 50, output: 'center',
    nearby: { anchors: churchClueExample.constraints[0].anchors, distance: 2, unit: 'mi' }, constraints: [],
    targets: [{ type: 'node', filters: [{ key: 'addr:housenumber', op: 'number_range', value: '100', end: '120' },
      { key: 'name', op: 'prefix', value: 'Saint ', end: null }, { key: 'ruins', op: 'missing', value: null, end: null }] }] };
  assert.deepEqual(readSharedPlan(encodeSharedPlan(nearby)), nearby);
});

test('drops a malformed or invalid clue plan, falling back to the query when there is one', () => {
  const plan = text => '#' + new URLSearchParams({ c: text, map: '13/0/0', b: 'dark' }).toString();
  const invalid = [
    '{', '!!!', '', raw('hi'), raw('{"scope":"viewport"}'), raw([]), raw(null), '_w', raw('x'.repeat(9100)),
    encodeSharedPlan({ ...churchClueExample, scope: 'galaxy' }),
    encodeSharedPlan({ ...churchClueExample, constraints: [{ ...churchClueExample.constraints[0], distance: 99999 }] }),
    raw(['viewport', 'geom', 'church']),
    raw(['viewport', 'geom', [['nwr', [['amenity', 'equals', 'cafe']]]]]),
    raw(['viewport', 'geom', [['nwr', [['amenity', '=', 'cafe']]]], [[1, 2, 3, 4]]])
  ];
  for (const text of invalid) assert.equal(parse(plan(text)), null, text.slice(0, 40));
  assert.deepEqual(parse(plan(raw(['viewport', 'geom', [['nwr', [['amenity', '=', 'cafe']]]]]))).clues, {
    scope: 'viewport', place: null, nearby: null, output: 'geom', limit: null, constraints: [],
    targets: [{ type: 'nwr', filters: [{ key: 'amenity', op: 'equals', value: 'cafe', end: null }] }]
  });
  const fallback = parse(withHash({ c: '{' }));
  assert.equal(fallback.query, query);
  assert.equal(fallback.clues, null);
});

test('a shared clue plan keeps only the fields the compiler reads', () => {
  const extra = { ...churchClueExample, note: 'hi', targets: [{ ...churchClueExample.targets[0], extra: 1 }] };
  assert.deepEqual(shareablePlan(extra), churchClueExample);
  assert.equal(shareablePlan({ ...churchClueExample, targets: [] }), null);
  assert.equal(shareablePlan({ ...churchClueExample, targets: 'church' }), null);
  assert.equal(shareablePlan(undefined), null);
  assert.deepEqual(shareablePlan(churchClueExample), churchClueExample);
});

test('ignores empty, oversized, unrelated and garbled hashes without throwing', () => {
  assert.equal(parse(''), null);
  assert.equal(parse(null), null);
  assert.equal(parse('#results'), null);
  assert.equal(parse('#q=%20%20'), null);
  assert.equal(parse('#' + new URLSearchParams({ q: 'x'.repeat(30001) })), null);
  for (const hash of ['#%', '#q=%E0%A4%A', '#&&&==', '#q=a&map=%FF/%FF', '#q=a&b=dark&tm=%2F%2F&f=%2F&d=%2F&p=%2F%2F', '#c=%7B%7D&s=world']) {
    assert.doesNotThrow(() => parse(hash), hash);
  }
  assert.equal(parse('#q=a&b=dark&tm=%2F%2F&f=%2F&d=%2F&p=%2F%2F').query, 'a');
});
