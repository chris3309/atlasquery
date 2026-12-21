import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isochroneUrl, maxOutlinePoints, parseMinutes, polyFilter, reachLabel, reachText, readIsochrone, ringBounds, searchArea, simplifyRing } from '../public/reach.js';
import { prepareOverpassRequest } from '../public/query.js';
import { polygonArea } from '../public/measure.js';

// A rough circle of [lon, lat] positions around a point, closed like GeoJSON.
function circle(lat, lon, radiusDegrees, count, wobble = 0) {
  const ring = Array.from({ length: count }, (_, index) => {
    const angle = index / count * 2 * Math.PI;
    const radius = radiusDegrees * (1 + wobble * Math.sin(angle * 7));
    return [lon + radius * Math.cos(angle) / Math.cos(lat * Math.PI / 180), lat + radius * Math.sin(angle)];
  });
  return [...ring, ring[0]];
}

test('travel time is read in whole minutes from 1 to 60', () => {
  assert.deepEqual(parseMinutes('15'), { value: 15 });
  assert.deepEqual(parseMinutes(' 20 min '), { value: 20 });
  assert.deepEqual(parseMinutes('1 h'), { value: 60 });
  assert.deepEqual(parseMinutes('0.5 hours'), { value: 30 });
  assert.deepEqual(parseMinutes('7,4'), { value: 7 });
  for (const bad of ['', 'soon', '0', '61', '2 h', '-5']) assert.ok(parseMinutes(bad).error, bad);
});

test('labels name the time and the way of travel', () => {
  assert.equal(reachLabel('walk', 15), '15 min walk');
  assert.equal(reachLabel('bike', 60), '1 h bike ride');
  assert.equal(reachLabel('drive', 5), '5 min drive');
});

test('the isochrone request is a GET link to Valhalla with the chosen costing', () => {
  const url = new URL(isochroneUrl({ lat: 38.6270041, lon: -90.1994 + 360 }, 'bike', 20));
  assert.equal(url.origin, 'https://valhalla1.openstreetmap.de');
  assert.equal(url.pathname, '/isochrone');
  const request = JSON.parse(url.searchParams.get('json'));
  assert.deepEqual(request.locations, [{ lat: 38.627004, lon: -90.1994 }]);
  assert.equal(request.costing, 'bicycle');
  assert.deepEqual(request.contours, [{ time: 20 }]);
  assert.equal(request.polygons, true);
  assert.throws(() => isochroneUrl({ lat: 1, lon: 1 }, 'fly', 10), /walk, bike or drive/);
  assert.throws(() => isochroneUrl({ lat: 95, lon: 1 }, 'walk', 10), /starting point/);
});

test('reads the largest piece of a Valhalla answer and counts what the outline leaves out', () => {
  const big = circle(38.63, -90.2, 0.02, 60);
  const small = circle(38.7, -90.2, 0.002, 12);
  const hole = circle(38.63, -90.2, 0.003, 10);
  const answer = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { contour: 15 }, geometry: { type: 'MultiPolygon', coordinates: [[small], [big, hole]] } }] };
  const result = readIsochrone(answer);
  assert.equal(result.ring.length, 60, 'the closing repeat is dropped');
  assert.deepEqual(result.ring[0], { lat: big[0][1], lon: big[0][0] });
  assert.equal(result.holes, 1);
  assert.equal(result.dropped, 1);
  const plain = readIsochrone({ features: [{ geometry: { type: 'Polygon', coordinates: [big] } }] });
  assert.equal(plain.dropped, 0);
  assert.equal(plain.holes, 0);
});

test('service errors and empty answers become readable messages', () => {
  assert.throws(() => readIsochrone({ error_code: 171, error: 'No suitable edges near location', status_code: 400 }), /Move it onto a street/);
  assert.throws(() => readIsochrone({ error_code: 154, error: 'Path distance exceeds the max distance limit' }), /could not draw this area: Path distance/);
  assert.throws(() => readIsochrone({ features: [] }), /no area/);
  assert.throws(() => readIsochrone(null), /no area/);
  assert.throws(() => readIsochrone({ features: [{ geometry: { type: 'Polygon', coordinates: [[[179.9, 1], [-179.9, 1], [-179.9, 2], [179.9, 1]]] } }] }), /180° meridian/);
});

test('outlines are simplified to at most 120 points and keep their shape', () => {
  const ring = circle(51.5, -0.12, 0.05, 900, 0.15).slice(0, -1).map(([lon, lat]) => ({ lat, lon }));
  const simple = simplifyRing(ring);
  assert.ok(simple.length <= maxOutlinePoints && simple.length > 60, `${simple.length} points`);
  assert.deepEqual(simple[0], ring[0]);
  const ratio = polygonArea(simple) / polygonArea(ring);
  assert.ok(ratio > 0.97 && ratio < 1.03, `area kept to ${ratio}`);
  const short = ring.slice(0, 10);
  assert.deepEqual(simplifyRing(short), short);
});

test('the poly: filter and box around an outline', () => {
  const ring = [{ lat: 38.6, lon: -90.3 }, { lat: 38.7, lon: -90.3 }, { lat: 38.7123456, lon: -90.1 }];
  assert.equal(polyFilter(ring), 'poly:"38.6 -90.3 38.7 -90.3 38.71235 -90.1"');
  assert.deepEqual(ringBounds(ring), [38.6, -90.3, 38.7123456, -90.1]);
  const area = searchArea(ring, { mode: 'walk', minutes: 10, from: 'marked point' });
  assert.equal(area.label, '10 min walk');
  assert.equal(area.points, 3);
});

test('a search area replaces bbox filters with the outline and bbox settings with its box', () => {
  const area = searchArea([{ lat: 38.6, lon: -90.3 }, { lat: 38.7, lon: -90.3 }, { lat: 38.7, lon: -90.1 }], { mode: 'drive', minutes: 5 });
  const view = [38, -91, 39, -89];
  const filters = prepareOverpassRequest('[out:json];\n(node[amenity=cafe]({{bbox}});way[amenity=cafe]( {{bbox}} ););\nout center;', view, { area });
  assert.equal(filters.usesArea, true);
  assert.equal(filters.query.split('poly:"38.6 -90.3 38.7 -90.3 38.7 -90.1"').length, 3);
  assert.ok(!filters.query.includes('{{bbox}}'));
  const setting = prepareOverpassRequest('[out:json][bbox:{{bbox}}];\nnode[amenity=cafe];\nout;', view, { area });
  assert.equal(setting.usesArea, false);
  assert.match(setting.query, /\[bbox:38\.600000,-90\.300000,38\.700000,-90\.100000\]/);
  // A query with no {{bbox}} is not limited, and without an area nothing changes.
  const fixed = prepareOverpassRequest('[out:json];node(1);out;', view, { area });
  assert.equal(fixed.usesArea, false);
  assert.equal(fixed.usesViewport, false);
  const plain = prepareOverpassRequest('[out:json];node({{bbox}});out;', view);
  assert.equal(plain.query, '[out:json];node(38.000000,-91.000000,39.000000,-89.000000);out;');
  assert.equal(plain.usesArea, false);
});

test('copied text holds the start and a closed WKT outline', () => {
  const text = reachText({ ring: [{ lat: 1, lon: 2 }, { lat: 1.5, lon: 2 }, { lat: 1.5, lon: 2.5 }], mode: 'walk', minutes: 15, origin: { lat: 1.2, lon: 362.2 }, from: 'map center' });
  const [first, second] = text.split('\n');
  assert.equal(first, '15 min walk from 1.2, 2.2 (map center)');
  assert.equal(second, 'POLYGON((2 1, 2 1.5, 2.5 1.5, 2 1))');
});
