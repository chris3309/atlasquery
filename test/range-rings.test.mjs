import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { direct, inverse } from '../public/measure.js';
import {
  bearingPath, labelBearing, labelPoint, maxRings, parseBearing, parseRadii, parseSpread, rangeText, ringPath, wedgePath
} from '../public/range-rings.js';
import { countedTools } from '../public/map-tools-menu.js';
import { filterActions, paletteActions } from '../public/command-palette.js';
import { clickToolClasses } from '../public/pin-layer.js';

const read = path => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const dms = (d, m, s) => Math.sign(d) * (Math.abs(d) + m / 60 + s / 3600);
const radii = text => parseRadii(text).rings.map(ring => [ring.meters, ring.label]);

// Largest step in longitude between neighbouring points: a jump near 360 would draw a line across the map.
function largestJump(points) {
  let jump = 0;
  for (let index = 1; index < points.length; index++) jump = Math.max(jump, Math.abs(points[index].lon - points[index - 1].lon));
  return jump;
}

test('the direct problem matches Vincenty’s worked example', () => {
  // Flinders Peak to Buninyong, from Vincenty (1975).
  const from = { lat: dms(-37, 57, 3.72030), lon: dms(144, 25, 29.52440) };
  const to = direct(from, dms(306, 52, 5.37), 54972.271);
  assert.ok(Math.abs(to.lat - dms(-37, 39, 10.15610)) < 1e-8, `lat ${to.lat}`);
  assert.ok(Math.abs(to.lon - dms(143, 55, 35.38390)) < 1e-8, `lon ${to.lon}`);
  // Vincenty gives the reverse azimuth; the bearing on arrival is its opposite.
  assert.ok(Math.abs(to.finalBearing - (dms(127, 10, 25.07) + 180)) < 1e-5);
});

test('the direct and inverse problems agree, far and near, across the antimeridian and by the poles', () => {
  const cases = [
    [{ lat: 38.8, lon: -90.7 }, 45, 10000],
    [{ lat: 0, lon: 179.9 }, 90, 50000],
    [{ lat: 89.9, lon: 20 }, 10, 30000],
    [{ lat: -60, lon: -10 }, 200, 9000000],
    [{ lat: 10, lon: 0 }, 300, 19000000]
  ];
  for (const [from, bearing, meters] of cases) {
    const to = direct(from, bearing, meters);
    const back = inverse(from, to);
    assert.ok(Math.abs(back.distance - meters) < 1e-3, `${JSON.stringify(from)} ${meters}: ${back.distance}`);
    if (meters < 19000000) assert.ok(Math.abs(((back.bearing - bearing) % 360 + 540) % 360 - 180) < 1e-6);
  }
  // The longitude is the copy nearest the start, so it may run past 180°.
  assert.ok(direct({ lat: 0, lon: 179.9 }, 90, 50000).lon > 180);
  assert.ok(Math.abs(direct({ lat: 12, lon: 34 }, 77, 0).lat - 12) < 1e-12);
});

test('radii take units as written, and a bare number takes the unit after it', () => {
  assert.deepEqual(radii('1, 5, 10 km'), [[1000, '1 km'], [5000, '5 km'], [10000, '10 km']]);
  assert.deepEqual(radii('500 m, 1, 2 mi'), [[500, '500 m'], [1609.344, '1 mi'], [3218.688, '2 mi']]);
  assert.deepEqual(radii('2nmi; 5 nautical miles and 10'), [[3704, '2 nmi'], [9260, '5 nmi'], [18520, '10 nmi']]);
  assert.deepEqual(radii('100 ft 1 mile'), [[30.48, '100 ft'], [1609.344, '1 mi']]);
  assert.deepEqual(radii('3 mi, 5'), [[4828.032, '3 mi'], [8046.72, '5 mi']]);
  assert.deepEqual(radii('5'), [[5000, '5 km']]);
  assert.deepEqual(radii('10 km 2.5 KM 10km .5'), [[500, '0.5 km'], [2500, '2.5 km'], [10000, '10 km']]);
  assert.deepEqual(radii('1000 m, 1 km'), [[1000, '1000 m']]);
});

test('radii that cannot be drawn give an error to show', () => {
  for (const text of ['', '  ', 'km', 'abc', '1 parsec', '0 km', '-5 km', '25000 km', '1, 2, x']) {
    const result = parseRadii(text);
    assert.equal(result.rings.length, 0, text);
    assert.match(result.error, /\w/, text);
  }
  assert.match(parseRadii('1 parsec').error, /Unknown unit/);
  const many = Array.from({ length: maxRings + 1 }, (_, index) => index + 1).join(', ');
  assert.match(parseRadii(many).error, /at most 12/);
  assert.equal(parseRadii('20000 km').error, null);
});

test('bearings are degrees from true north or compass points, and the spread is a half-width', () => {
  assert.deepEqual(parseBearing(''), { value: null, error: null });
  assert.equal(parseBearing('45').value, 45);
  assert.equal(parseBearing('045°').value, 45);
  assert.equal(parseBearing('45.5 T').value, 45.5);
  assert.equal(parseBearing('360').value, 0);
  assert.equal(parseBearing('ne').value, 45);
  assert.equal(parseBearing('WSW').value, 247.5);
  for (const text of ['361', '-10', 'north-ish', '1e3']) assert.match(parseBearing(text).error, /bearing/, text);
  assert.deepEqual(parseSpread(''), { value: null, error: null });
  assert.equal(parseSpread('10').value, 10);
  assert.equal(parseSpread('±7.5°').value, 7.5);
  assert.equal(parseSpread('+/- 3').value, 3);
  assert.equal(parseSpread('0').value, null);
  for (const text of ['180', '-5', 'wide']) assert.match(parseSpread(text).error, /spread/, text);
});

test('a ring is true distance all the way round', () => {
  const center = { lat: 38.8, lon: -90.7 };
  const { points, enclosesPole } = ringPath(center, 10000);
  assert.equal(enclosesPole, null);
  assert.ok(points.length >= 181);
  for (const point of points) assert.ok(Math.abs(inverse(center, point).distance - 10000) < 1e-3);
  // Closed: it ends where it starts, and runs clockwise from due north.
  assert.ok(Math.abs(points[0].lat - points.at(-1).lat) < 1e-9 && Math.abs(points[0].lon - points.at(-1).lon) < 1e-9);
  assert.ok(points[0].lat > center.lat && Math.abs(points[0].lon - center.lon) < 1e-9);
  assert.ok(points[45].lon > center.lon);
  // An ellipsoid, not a sphere: 10 km north spans fewer degrees of latitude than a sphere of the mean radius would give.
  assert.notEqual(points[0].lat - center.lat, 10000 / 6371008.8 * 180 / Math.PI);
});

test('a ring across the antimeridian stays in one piece beside its center', () => {
  for (const center of [{ lat: 0, lon: 179.9 }, { lat: -45, lon: -179.95 }, { lat: 65, lon: 180 }]) {
    const { points } = ringPath(center, 50000);
    assert.ok(largestJump(points) < 5, `${center.lon}: jump ${largestJump(points)}`);
    for (const point of points) {
      assert.ok(Math.abs(point.lon - center.lon) < 3, `${point.lon} near ${center.lon}`);
      assert.ok(Math.abs(inverse(center, point).distance - 50000) < 1e-3);
    }
  }
  // A center clicked on a copy of the world east of 180° keeps the ring on that copy.
  const east = ringPath({ lat: 10, lon: 400 }, 20000).points;
  assert.ok(east.every(point => Math.abs(point.lon - 400) < 1));
});

test('a ring around a pole runs once across the map without breaking', () => {
  const center = { lat: 89.5, lon: 10 };
  const { points, enclosesPole } = ringPath(center, 100000);
  assert.equal(enclosesPole, 'north');
  assert.ok(Math.abs(Math.abs(points.at(-1).lon - points[0].lon) - 360) < 1e-6);
  assert.ok(largestJump(points) <= 3.001);
  // It sits around the center's longitude, half a turn either side.
  const lons = points.map(point => point.lon);
  assert.ok(Math.min(...lons) >= center.lon - 180 - 1e-6 && Math.max(...lons) <= center.lon + 180 + 1e-6);
  for (const point of points) assert.ok(Math.abs(inverse(center, point).distance - 100000) < 1e-3);
  assert.equal(ringPath({ lat: -89.8, lon: -120 }, 40000).enclosesPole, 'south');
  // Near a pole but not round it: the ring closes, splitting steps where the longitude turns fast.
  const near = ringPath({ lat: -89, lon: 45 }, 50000);
  assert.equal(near.enclosesPole, null);
  assert.ok(Math.abs(near.points.at(-1).lon - near.points[0].lon) < 1e-6);
  const tiny = ringPath({ lat: 89.99, lon: 0 }, 1000);
  assert.ok(tiny.points.length > 181 && largestJump(tiny.points) <= 3.001);
  // Round both poles, a ring is a small circle round the far side of the Earth, and does not wind.
  assert.equal(ringPath({ lat: 40, lon: -90 }, 15000000).enclosesPole, null);
});

test('the bearing line runs out along its geodesic, and the cone closes on the center', () => {
  const center = { lat: 38.8, lon: -90.7 };
  const line = bearingPath(center, 45, 10000);
  assert.deepEqual(line[0], center);
  const end = line.at(-1);
  assert.ok(Math.abs(inverse(center, end).distance - 10000) < 1e-3);
  assert.ok(Math.abs(inverse(center, end).bearing - 45) < 1e-6);
  const long = bearingPath({ lat: 50, lon: 170 }, 80, 2000000);
  assert.ok(long.length > 50 && largestJump(long) < 3 && long.at(-1).lon > 180);

  const cone = wedgePath(center, 45, 10, 10000);
  assert.equal(cone.enclosesPole, false);
  assert.deepEqual(cone.points[0], center);
  for (const edge of [35, 55]) {
    const tip = direct(center, edge, 10000);
    assert.ok(cone.points.some(point => Math.abs(point.lat - tip.lat) < 1e-9 && Math.abs(point.lon - tip.lon) < 1e-9), `edge ${edge}`);
  }
  // A cone across the antimeridian keeps going east, and one holding a pole says so.
  assert.ok(largestJump(wedgePath({ lat: 40, lon: 179.5 }, 90, 10, 200000).points) < 3);
  assert.equal(wedgePath({ lat: 89.5, lon: 0 }, 0, 20, 200000).enclosesPole, true);
  assert.equal(wedgePath({ lat: 89.5, lon: 0 }, 180, 20, 200000).enclosesPole, false);
});

test('labels sit north, or opposite the bearing', () => {
  assert.equal(labelBearing(null), 0);
  assert.equal(labelBearing(45), 225);
  assert.equal(labelBearing(270), 90);
  const { points } = ringPath({ lat: 0, lon: 0 }, 5000);
  assert.equal(labelPoint(points, 0).bearing, 0);
  assert.equal(labelPoint(points, 90).bearing, 90);
  assert.equal(labelPoint(points, 359.4).bearing % 360, 0);
});

test('the copied text names the center, rings, bearing and the points along it', () => {
  const rings = parseRadii('1, 5 km').rings;
  const center = { lat: 38.8, lon: -90.7 };
  const text = rangeText({ center, source: 'marked point', rings, bearing: 45, spread: 10 });
  const lines = text.split('\n');
  assert.equal(lines[1], 'Center: 38.800000, -90.700000 (marked point)');
  assert.equal(lines[2], 'Rings: 1 km, 5 km');
  assert.equal(lines[3], 'Bearing: 45.0° NE true');
  assert.equal(lines[4], 'Cone: ±10°, 35.0° NE to 55.0° NE');
  const along = direct(center, 45, 5000);
  assert.ok(lines.includes(`5 km: ${along.lat.toFixed(6)}, ${along.lon.toFixed(6)}`));
  assert.ok(lines.includes('Cone edges at 5 km:'));
  const plain = rangeText({ center: { lat: -10, lon: 190 }, rings });
  assert.deepEqual(plain.split('\n').slice(1), ['Center: -10.000000, -170.000000', 'Rings: 1 km, 5 km']);
});

test('range rings sit in the Analyze group, count as a map tool and are in the command palette', () => {
  const html = read('index.html');
  const analyze = html.slice(html.indexOf('id="map-tools-analyze"'), html.indexOf('id="map-tools-display"'));
  assert.match(analyze, /<button id="range-toggle"[^>]*aria-pressed="false"[^>]*aria-controls="range-panel"/);
  assert.match(html, /<section class="sight-panel range-panel" id="range-panel"[^>]*hidden>/);
  for (const name of ['radii', 'bearing', 'spread', 'copy', 'close', 'mark', 'center', 'stats', 'status']) {
    assert.ok(html.includes(`data-range="${name}"`), name);
  }
  assert.ok(countedTools.includes('range-toggle'));
  assert.ok(clickToolClasses.includes('range-active'));
  const action = paletteActions.find(item => item.target === '#range-toggle');
  assert.ok(action);
  assert.equal(filterActions(paletteActions, 'range rings')[0]?.action.id, action.id);
  assert.equal(filterActions(paletteActions, 'bearing')[0]?.action.id, action.id);
  // One map tool at a time: each point-placing tool closes the others.
  const app = read('app.js');
  assert.match(app, /createRangeRingsTool\(\{[^\n]*onActivate: \(\) => \{[^}]*sight\.setActive\(false\)[^}]*sun\.close\(\)[^}]*measure\.setActive\(false\)/);
  for (const tool of ['sun', 'measure']) {
    assert.match(app, new RegExp(`const ${tool} = create\\w+\\(\\{[^\\n]*onActivate: \\(\\) => \\{[^}]*rangeRings\\.close\\(\\)`), tool);
  }
  assert.match(app, /if \(sight\.active\) rangeRings\.close\(\)/);
  // Map tool colors come from the theme, not from the script.
  assert.doesNotMatch(read('range-rings-tool.js'), /#[0-9a-f]{3,8}\b|rgb\(/i);
});
