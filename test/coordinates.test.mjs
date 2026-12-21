import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  encodePlusCode, formatCoordinate, formatDecimal, formatDms, formatZoom, latitudeBand, metersPerPixel, nextFormat, scaleBar, toDms, toMgrs, toUtm, utmZone, wrapLongitude
} from '../public/coordinates.js';
import { copyTarget, copyText, hudReading } from '../public/coordinate-hud.js';

// Reference eastings and northings agree to the millimetre with an independent implementation of the USGS
// (Snyder, Professional Paper 1395) series. The Eiffel Tower is the worked example in Chris Veness's geodesy library.
const references = [
  { name: 'Eiffel Tower', lat: 48.8582, lng: 2.2945, utm: [31, 448251.795, 5411932.678], mgrs: '31U DQ 48251 11932' },
  { name: 'Statue of Liberty', lat: 40.689247, lng: -74.044502, utm: [18, 580735.645, 4504700.381], mgrs: '18T WL 80735 04700' },
  { name: 'Sydney Opera House', lat: -33.856784, lng: 151.215297, utm: [56, 334900.261, 6252290.522], mgrs: '56H LH 34900 52290' },
  { name: 'Christ the Redeemer', lat: -22.951916, lng: -43.210487, utm: [23, 683477.821, 7460685.52], mgrs: '23K PQ 83477 60685' },
  { name: 'McMurdo Station', lat: -77.846323, lng: 166.668235, utm: [58, 539202.677, 1358222.785], mgrs: '58C EU 39202 58222' },
  { name: 'Longyearbyen, Svalbard', lat: 78.2232, lng: 15.6267, utm: [33, 514278.715, 8683355.47], mgrs: '33X WG 14278 83355' },
  { name: 'Bergen, Norway', lat: 60.3913, lng: 5.3221, utm: [32, 297353.933, 6700648.346], mgrs: '32V KN 97353 00648' },
  { name: 'Greenwich', lat: 51.4778, lng: -0.0014, utm: [30, 708220.893, 5707224.828], mgrs: '30U YC 08220 07224' },
  { name: 'Null Island', lat: 0, lng: 0, utm: [31, 166021.443, 0], mgrs: '31N AA 66021 00000' },
  { name: 'Zone 19 west edge', lat: 40, lng: -72, utm: [19, 243900.352, 4432069.057], mgrs: '19T BE 43900 32069' },
  { name: 'Svalbard zone 35 at 83.9° N', lat: 83.9, lng: 30, utm: [35, 535575.68, 9317856.467], mgrs: '35X NP 35575 17856' }
];

for (const { name, lat, lng, utm, mgrs } of references) {
  test(`converts ${name} to UTM and MGRS`, () => {
    const result = toUtm(lat, lng);
    assert.equal(result.zone, utm[0]);
    assert.ok(Math.abs(result.easting - utm[1]) < 0.005, `easting ${result.easting}`);
    assert.ok(Math.abs(result.northing - utm[2]) < 0.005, `northing ${result.northing}`);
    assert.equal(toMgrs(lat, lng), mgrs);
  });
}

test('MGRS truncates rather than rounds and supports coarser precision', () => {
  assert.equal(toMgrs(48.8582, 2.2945, 4), '31U DQ 4825 1193');
  assert.equal(toMgrs(48.8582, 2.2945, 1), '31U DQ 4 1');
  assert.equal(toMgrs(48.8582, 2.2945, 0), '31U DQ');
});

test('applies the Norway and Svalbard zone exceptions', () => {
  assert.equal(utmZone(60, 2.99), 31);
  assert.equal(utmZone(60, 3), 32);
  assert.equal(utmZone(63.99, 11.99), 32);
  assert.equal(utmZone(64, 5), 31);
  assert.equal(utmZone(55.99, 5), 31);
  assert.equal(utmZone(72, 8.99), 31);
  assert.equal(utmZone(72, 9), 33);
  assert.equal(utmZone(80, 20.99), 33);
  assert.equal(utmZone(80, 21), 35);
  assert.equal(utmZone(80, 33), 37);
  assert.equal(utmZone(80, 41.99), 37);
  assert.equal(utmZone(80, 42), 38);
  assert.equal(utmZone(71.99, 9), 32);
  assert.match(toMgrs(78, 10), /^33X /);
});

test('picks zones and bands at their edges', () => {
  assert.equal(utmZone(40, -72), 19);
  assert.equal(utmZone(40, -72.000001), 18);
  assert.equal(utmZone(0, -180), 1);
  assert.equal(utmZone(0, 180), 1);
  assert.equal(utmZone(0, 179.999), 60);
  assert.equal(latitudeBand(0), 'N');
  assert.equal(latitudeBand(-0.0001), 'M');
  assert.equal(latitudeBand(-80), 'C');
  assert.equal(latitudeBand(72), 'X');
  assert.equal(latitudeBand(84), 'X');
  assert.equal(latitudeBand(84.0001), '');
  assert.equal(toMgrs(10, 180), toMgrs(10, -180));
  assert.equal(toMgrs(10, 540), toMgrs(10, 180));
});

test('has no MGRS in the polar UPS regions', () => {
  assert.equal(toMgrs(84.5, 0), '');
  assert.equal(toMgrs(-80.5, 0), '');
  assert.equal(toUtm(89, 0), null);
  assert.equal(toMgrs(NaN, 0), '');
  assert.equal(formatCoordinate('mgrs', 86, 10), '');
});

test('rounds DMS seconds and carries into minutes and degrees', () => {
  assert.deepEqual(toDms(59.9999, 0), { degrees: 60, minutes: 0, seconds: 0, negative: false });
  assert.deepEqual(toDms(59.9999, 1), { degrees: 59, minutes: 59, seconds: 59.6, negative: false });
  assert.deepEqual(toDms(-12.5, 1), { degrees: 12, minutes: 30, seconds: 0, negative: true });
  assert.equal(formatDms(59.9999, 0, 0), '60°00\'00"N 0°00\'00"E');
  assert.equal(formatDms(59.99999, 29.999999), '60°00\'00.0"N 30°00\'00.0"E');
  assert.equal(formatDms(48.8582, 2.2945), '48°51\'29.5"N 2°17\'40.2"E');
  assert.equal(formatDms(-33.856784, -43.210487), '33°51\'24.4"S 43°12\'37.8"W');
  assert.equal(formatDms(40.5, -74.0001), '40°30\'00.0"N 74°00\'00.4"W');
});

test('does not mark a value that rounds to zero as south or west', () => {
  assert.equal(formatDms(-0.00001, -0.00001), '0°00\'00.0"N 0°00\'00.0"E');
  assert.equal(formatDecimal(-0.000001, -0.000001), '0.00000, 0.00000');
});

test('formats signed decimal degrees and wraps longitude', () => {
  assert.equal(formatDecimal(38.627, -90.1994), '38.62700, -90.19940');
  assert.equal(formatDecimal(38.627, 269.8006), '38.62700, -90.19940');
  assert.equal(formatDecimal(1, 180), '1.00000, -180.00000');
  assert.equal(formatDecimal(91, 0), '');
  assert.equal(wrapLongitude(190), -170);
  assert.equal(wrapLongitude(-190), 170);
});

test('cycles formats in order', () => {
  assert.equal(nextFormat('dd'), 'dms');
  assert.equal(nextFormat('dms'), 'mgrs');
  assert.equal(nextFormat('mgrs'), 'plus');
  assert.equal(nextFormat('plus'), 'dd');
  assert.equal(formatCoordinate('dd', 0, 0), '0.00000, 0.00000');
  assert.equal(formatCoordinate('mgrs', 0, 0), '31N AA 66021 00000');
});

test('labels zoom levels', () => {
  assert.equal(formatZoom(12), 'Z12');
  assert.equal(formatZoom(12.25), 'Z12.3');
  assert.equal(formatZoom(NaN), '');
});

test('sizes a metric scale bar for zoom and latitude', () => {
  assert.ok(Math.abs(metersPerPixel(0, 0) - 156543.034) < 0.001);
  assert.ok(Math.abs(metersPerPixel(60, 10) - metersPerPixel(0, 10) / 2) < 1e-9);
  assert.deepEqual(scaleBar(1, 96), { meters: 50, pixels: 50, label: '50 m' });
  assert.deepEqual(scaleBar(10, 100), { meters: 1000, pixels: 100, label: '1 km' });
  assert.equal(scaleBar(30, 100).label, '2 km');
  assert.equal(scaleBar(0.01, 96).label, '0.5 m');
  const bar = scaleBar(metersPerPixel(38.6, 12), 84);
  assert.equal(bar.label, '2 km');
  assert.ok(bar.pixels <= 84 && bar.pixels > 84 / 5);
  // Higher latitudes cover less ground per pixel, so the same zoom gives a shorter distance.
  assert.ok(scaleBar(metersPerPixel(70, 12), 84).meters < bar.meters);
  assert.equal(scaleBar(NaN), null);
  assert.equal(scaleBar(metersPerPixel(90, 3)), null);
});

test('reads the cursor, then the marked point, then the center', () => {
  const cursor = { lat: 1, lng: 1 };
  const pin = { lat: 2, lng: 2 };
  const center = { lat: 3, lng: 3 };
  assert.deepEqual(hudReading({ cursor, pin, center, hover: true }), { source: 'cursor', point: cursor });
  assert.deepEqual(hudReading({ cursor, pin, center, hover: false }), { source: 'pin', point: pin });
  assert.deepEqual(hudReading({ cursor: null, pin: null, center, hover: true }), { source: 'center', point: center });
  assert.deepEqual(copyTarget({ pin, center }), { source: 'pin', point: pin });
  assert.deepEqual(copyTarget({ pin: null, center }), { source: 'center', point: center });
  assert.equal(copyText('mgrs', { lat: 48.8582, lng: 2.2945 }), '31U DQ 48251 11932');
  assert.equal(copyText('mgrs', { lat: 85, lng: 10 }), '85.00000, 10.00000');
});

test('plus codes match the Open Location Code test vectors', () => {
  // From the specification's encoding tests.
  const vectors = [
    [20.375, 2.775, 6, '7FG49Q00+'], [20.3700625, 2.7821875, 10, '7FG49QCJ+2V'], [20.3701125, 2.782234375, 11, '7FG49QCJ+2VX'],
    [47.0000625, 8.0000625, 10, '8FVC2222+22'], [-41.2730625, 174.7859375, 10, '4VCPPQGP+Q9'], [0.5, -179.5, 4, '62G20000+'],
    [-89.5, -179.5, 4, '22220000+'], [-89.9999375, -179.9999375, 10, '22222222+22'], [0.5, 179.5, 4, '6VGX0000+'],
    [1, 1, 11, '6FH32222+222'], [90, 1, 4, 'CFX30000+'], [92, 1, 4, 'CFX30000+'], [90, 1, 10, 'CFX3X2X2+X2'],
    [1, 180, 4, '62H20000+'], [1, 181, 4, '62H30000+']
  ];
  for (const [lat, lng, length, code] of vectors) assert.equal(encodePlusCode(lat, lng, length), code, `${lat}, ${lng}`);
  assert.equal(encodePlusCode(38.627, -90.199), '86CFJRG2+RC');
  assert.equal(encodePlusCode(NaN, 1), '');
  assert.equal(encodePlusCode(1, 1, 7), '');
});

test('plus codes round-trip through the Go to box decoder', async () => {
  const { decodePlusCode } = await import('../public/goto-location.js');
  for (const [lat, lng] of [[38.627, -90.199], [-33.8568, 151.2153], [64.1466, -21.9426], [-0.00001, 179.99999], [89.9999, 0]]) {
    const area = decodePlusCode(encodePlusCode(lat, lng));
    assert.ok(lat >= area.south && lat <= area.north && area.west <= lng + 1e-9 && lng < area.east + 1e-9, `${lat}, ${lng}`);
  }
});

test('the coordinate display shows a plus code', () => {
  assert.equal(formatCoordinate('plus', 38.627, -90.199), '86CFJRG2+RC');
  assert.equal(formatCoordinate('plus', 38.627, 269.801), '86CFJRG2+RC');
  assert.equal(formatCoordinate('plus', 95, 0), '');
});
