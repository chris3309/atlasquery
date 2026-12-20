import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  authalicRadius, bearing, formatCoordinate, compassPoint, distance, formatArea, formatBearing, formatLength, geodesicPath, haversine, inverse,
  measurePath, measurementText, normalizeLon, polygonArea, unwrapLon, vincenty, wgs84
} from '../public/measure.js';

const near = (actual, expected, tolerance, label) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label ?? 'value'}: ${actual} is not within ${tolerance} of ${expected}`);
};
const dms = (d, m, s) => Math.sign(d) * (Math.abs(d) + m / 60 + s / 3600);

// Area between two parallels and two meridians on the WGS84 ellipsoid, in closed form.
function ellipsoidZone(lat1, lat2, lonSpan) {
  const e2 = wgs84.f * (2 - wgs84.f);
  const e = Math.sqrt(e2);
  const q = lat => {
    const s = Math.sin(lat * Math.PI / 180);
    return (1 - e2) * (s / (1 - e2 * s * s) - Math.log((1 - e * s) / (1 + e * s)) / (2 * e));
  };
  return lonSpan * Math.PI / 180 * wgs84.a ** 2 / 2 * (q(lat2) - q(lat1));
}

// A box whose north and south edges follow parallels, made of many short great-circle edges.
function parallelBox(south, north, west, east, steps = 200) {
  const ring = [];
  for (let index = 0; index <= steps; index++) ring.push({ lat: south, lon: west + (east - west) * index / steps });
  for (let index = steps; index >= 0; index--) ring.push({ lat: north, lon: west + (east - west) * index / steps });
  return ring;
}

test('matches the Flinders Peak to Buninyong reference from Vincenty and Geoscience Australia', () => {
  const flinders = { lat: dms(-37, 57, 3.7203), lon: dms(144, 25, 29.5244) };
  const buninyong = { lat: dms(-37, 39, 10.1561), lon: dms(143, 55, 35.3839) };
  const result = vincenty(flinders, buninyong);
  near(result.distance, 54972.271, 0.001, 'distance');
  near(result.bearing, dms(306, 52, 5.37), 0.5 / 3600, 'initial bearing');
  near(result.finalBearing, dms(127, 10, 25.07) + 180, 0.5 / 3600, 'final bearing');
});

test('matches GeographicLib for JFK to Heathrow', () => {
  // GeographicLib Geodesic.WGS84.Inverse(40.6, -73.8, 51.6, -0.5).
  const result = inverse({ lat: 40.6, lon: -73.8 }, { lat: 51.6, lon: -0.5 });
  assert.equal(result.method, 'vincenty');
  near(result.distance, 5551759.400319, 0.001, 'distance');
  near(result.bearing, 51.198882845580, 1e-8, 'bearing');
  near(distance({ lat: 40.6, lon: -73.8 }, { lat: 51.6, lon: -0.5 }), 5551759.4, 0.01);
  near(bearing({ lat: 51.6, lon: -0.5 }, { lat: 40.6, lon: -73.8 }), 287.82, 0.01, 'reverse bearing');
});

test('handles long paths that cross the antimeridian', () => {
  // GeographicLib: Wellington to Salamanca crosses the antimeridian on its way to the far side of the world.
  const result = inverse({ lat: -41.32, lon: 174.81 }, { lat: 40.96, lon: -5.5 });
  near(result.distance, 19959679.267, 0.001, 'Wellington to Salamanca');
  near(result.bearing, 161.067669986, 1e-6, 'bearing');
  // One degree of the equator across the antimeridian is one degree, not 359.
  const short = inverse({ lat: 0, lon: 179.5 }, { lat: 0, lon: -179.5 });
  near(short.distance, wgs84.a * Math.PI / 180, 1e-6, 'equator degree');
  near(short.bearing, 90, 1e-9, 'eastward');
  near(inverse({ lat: 0, lon: -179.5 }, { lat: 0, lon: 179.5 }).bearing, 270, 1e-9, 'westward');
  // Longitudes from a wrapped map copy give the same answer.
  near(distance({ lat: 10, lon: 540 }, { lat: 11, lon: -359 }), distance({ lat: 10, lon: 180 }, { lat: 11, lon: 1 }), 1e-6);
});

test('stays accurate for nearly antipodal points where Vincenty does not converge', () => {
  const from = { lat: 0, lon: 0 };
  const to = { lat: 0.5, lon: 179.7 };
  assert.equal(vincenty(from, to), null);
  // Karney's value for this pair, 19,944,127.421 m. The haversine fallback alone would be 6 km long.
  const result = inverse(from, to);
  near(result.distance, 19944127.421, 0.01, 'near-antipodal distance');
  assert.ok(Number.isFinite(result.bearing));
  // The neighbouring pair converges directly: Karney's 19,936,288.579 m.
  near(inverse(from, { lat: 0.5, lon: 179.5 }).distance, 19936288.579, 0.001);
  // Exactly antipodal points are joined by a meridian through a pole: half the meridian.
  near(distance(from, { lat: 0, lon: 180 }), 20003931.4586, 0.001, 'equatorial antipodes');
  near(distance({ lat: 10, lon: 20 }, { lat: -10, lon: -160 }), 20003931.4586, 0.001, 'antipodes');
});

test('returns zero for identical points and agrees with haversine at short range', () => {
  assert.equal(distance({ lat: 38.6, lon: -90.2 }, { lat: 38.6, lon: -90.2 }), 0);
  const a = { lat: 38.627, lon: -90.199 };
  const b = { lat: 38.631, lon: -90.19 };
  near(distance(a, b), haversine(a, b).distance, distance(a, b) * 0.005);
  near(bearing({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }), 0, 1e-9, 'north');
  near(bearing({ lat: 0, lon: 0 }, { lat: -1, lon: 0 }), 180, 1e-9, 'south');
});

test('computes a 1° by 1° box at the equator', () => {
  const box = [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 1, lon: 1 }, { lat: 1, lon: 0 }];
  // GeographicLib's PolygonArea gives 12,308,778,361 m² for this geodesic quadrilateral.
  near(polygonArea(box), 12308778361.469, 12308778361.469 * 1e-5, 'geodesic box');
  near(polygonArea([...box].reverse()), polygonArea(box), 1e-3, 'orientation does not matter');
  near(polygonArea(parallelBox(0, 1, 0, 1)), ellipsoidZone(0, 1, 1), ellipsoidZone(0, 1, 1) * 1e-4, 'box along parallels');
  // The same box across the antimeridian.
  near(polygonArea(box.map(point => ({ lat: point.lat, lon: point.lon + 179.5 }))), polygonArea(box), 1);
});

test('keeps areas well under 1% from the ellipsoid at country and city scale', () => {
  // About the size of Colorado, at mid-latitude, where a plain sphere would be off by about 0.3%.
  const state = ellipsoidZone(37, 41, 7);
  near(polygonArea(parallelBox(37, 41, -109.05, -102.05)), state, state * 1e-4, 'state');
  const highLatitude = ellipsoidZone(60, 70, 20);
  near(polygonArea(parallelBox(60, 70, 10, 30, 400)), highLatitude, highLatitude * 1e-4, 'high latitude');
  // A 100 m square in St. Louis is 10,000 m² to within a square meter.
  const lat = 38.627;
  const metersPerDegreeLat = distance({ lat: lat - 0.5, lon: -90.2 }, { lat: lat + 0.5, lon: -90.2 });
  const metersPerDegreeLon = distance({ lat, lon: -90.7 }, { lat, lon: -89.7 });
  const dLat = 100 / metersPerDegreeLat;
  const dLon = 100 / metersPerDegreeLon;
  const square = [{ lat, lon: -90.2 }, { lat, lon: -90.2 + dLon }, { lat: lat + dLat, lon: -90.2 + dLon }, { lat: lat + dLat, lon: -90.2 }];
  near(polygonArea(square), 10000, 1, 'city block');
  assert.equal(polygonArea(square.slice(0, 2)), 0);
  assert.ok(authalicRadius > 6371000 && authalicRadius < 6371010);
});

test('measures legs, running total, last bearing, and a closed shape', () => {
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 1, lon: 1 }, { lat: 1, lon: 0 }];
  const open = measurePath(points);
  assert.equal(open.points, 4);
  assert.equal(open.legs.length, 3);
  assert.equal(open.closed, false);
  assert.equal(open.area, undefined);
  near(open.legs[0].distance, 111319.491, 0.001);
  near(open.legs[1].total, open.legs[0].distance + open.legs[1].distance, 1e-6);
  near(open.total, open.legs.reduce((sum, leg) => sum + leg.distance, 0), 1e-6);
  near(open.bearing, 270, 0.01, 'last leg heads west');
  const closed = measurePath(points, { closed: true });
  assert.equal(closed.closed, true);
  near(closed.closingLeg.distance, distance(points[3], points[0]), 1e-6);
  near(closed.perimeter, open.total + closed.closingLeg.distance, 1e-6);
  near(closed.area, polygonArea(points), 1e-6);
  assert.equal(measurePath(points.slice(0, 2), { closed: true }).closed, false);
  assert.deepEqual(measurePath([]), { points: 0, legs: [], total: 0, bearing: null, closed: false });
});

test('formats lengths and areas in metric and imperial units', () => {
  assert.equal(formatLength(4.26, 'metric', 'en-US'), '4.3 m');
  assert.equal(formatLength(523.4, 'metric', 'en-US'), '523 m');
  assert.equal(formatLength(1234, 'metric', 'en-US'), '1.23 km');
  assert.equal(formatLength(56789, 'metric', 'en-US'), '56.8 km');
  assert.equal(formatLength(5551759.4, 'metric', 'en-US'), '5,552 km');
  assert.equal(formatLength(100, 'imperial', 'en-US'), '328 ft');
  assert.equal(formatLength(1609.344, 'imperial', 'en-US'), '1.00 mi');
  assert.equal(formatLength(5551759.4, 'imperial', 'en-US'), '3,450 mi');
  assert.equal(formatLength(NaN), '');
  assert.equal(formatArea(850, 'metric', 'en-US'), '850 m²');
  assert.equal(formatArea(25000, 'metric', 'en-US'), '2.50 ha');
  assert.equal(formatArea(12308778361, 'metric', 'en-US'), '12,309 km²');
  assert.equal(formatArea(4046.8564224, 'imperial', 'en-US'), '1.00 acres');
  assert.equal(formatArea(1609.344 ** 2, 'imperial', 'en-US'), '1.00 mi²');
  assert.equal(formatArea(12308778361, 'imperial', 'en-US'), '4,752 mi²');
});

test('picks units and decimals after rounding, so a value just under a step reads in the next one', () => {
  assert.equal(formatLength(999.6, 'metric', 'en-US'), '1.00 km');
  assert.equal(formatLength(999.4, 'metric', 'en-US'), '999 m');
  assert.equal(formatLength(9.96, 'metric', 'en-US'), '10 m');
  assert.equal(formatLength(9996, 'metric', 'en-US'), '10.0 km');
  assert.equal(formatLength(99960, 'metric', 'en-US'), '100 km');
  assert.equal(formatLength(999.6 * 0.3048, 'imperial', 'en-US'), '0.19 mi');
  assert.equal(formatLength(9.996 * 1609.344, 'imperial', 'en-US'), '10.0 mi');
  assert.equal(formatArea(9999.6, 'metric', 'en-US'), '1.00 ha');
  assert.equal(formatArea(999960, 'metric', 'en-US'), '1.00 km²');
  assert.equal(formatArea(639.6 * 4046.8564224, 'imperial', 'en-US'), '1.00 mi²');
  assert.equal(formatArea(9.996 * 4046.8564224, 'imperial', 'en-US'), '10.0 acres');
});

test('formats bearings with a compass point', () => {
  assert.equal(formatBearing(51.1989, 'en-US'), '51.2° NE');
  assert.equal(formatBearing(359.97, 'en-US'), '0.0° N');
  assert.equal(formatBearing(-90, 'en-US'), '270.0° W');
  assert.equal(compassPoint(202.5), 'SSW');
  assert.equal(formatBearing(null), '');
});

test('normalizes and unwraps longitudes', () => {
  assert.equal(normalizeLon(190), -170);
  assert.equal(normalizeLon(-180), -180);
  assert.equal(normalizeLon(540), -180);
  assert.equal(unwrapLon(179, -179), 181);
  assert.equal(unwrapLon(-179, 179), -181);
  assert.equal(unwrapLon(10, 20), 20);
});

test('follows the great circle for long drawn segments without jumping across the map', () => {
  const path = geodesicPath({ lat: 40.6, lon: -73.8 }, { lat: 51.6, lon: -0.5 });
  assert.ok(path.length > 10);
  assert.deepEqual(path[0], { lat: 40.6, lon: -73.8 });
  near(path.at(-1).lat, 51.6, 1e-9);
  near(path.at(-1).lon, -0.5, 1e-9);
  // The great circle from New York to London bulges north of both ends.
  assert.ok(Math.max(...path.map(point => point.lat)) > 52);
  const across = geodesicPath({ lat: -41.32, lon: 174.81 }, { lat: -33.9, lon: -151.2 });
  for (let index = 1; index < across.length; index++) assert.ok(Math.abs(across[index].lon - across[index - 1].lon) < 10);
  assert.ok(across.at(-1).lon > 180);
  assert.equal(geodesicPath({ lat: 1, lon: 179.9 }, { lat: 1, lon: -179.9 }).at(-1).lon.toFixed(1), '180.1');
});

test('writes a plain-text summary for the clipboard', () => {
  const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 1, lon: 1 }];
  const open = measurementText(points, { locale: 'en-US' });
  assert.match(open, /^Distance: 222 km$/m);
  assert.match(open, /^Leg 1: 111 km, bearing 90\.0° E, total 111 km$/m);
  assert.match(open, /^Leg 2: 111 km, bearing 0\.0° N, total 222 km$/m);
  assert.match(open, /^0\.000000, 1\.000000$/m);
  const closed = measurementText(points, { closed: true, units: 'imperial', locale: 'en-US' });
  assert.match(closed, /^Area: \d[\d,]* mi²$/m);
  assert.match(closed, /^Perimeter: \d+ mi$/m);
  assert.match(closed, /^Leg 3 \(closing\): /m);
  assert.match(measurementText([{ lat: 1, lon: 361 }], { locale: 'en-US' }), /^1\.000000, 1\.000000$/m);
});

test('coordinates never read as -0.000000', () => {
  assert.equal(formatCoordinate({ lat: -0.0000001, lon: -0.0000002 }), '0.000000, 0.000000');
  assert.equal(formatCoordinate({ lat: -0.000001, lon: 200 }), '-0.000001, -160.000000');
});
