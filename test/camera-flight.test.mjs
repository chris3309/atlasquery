import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cameraMode, cinematicPreference, cinematicStorageKey, distanceKm, flightDuration, flightEase, flightReadout,
  formatDistance, formatLatitude, formatLongitude, isFarMove, planFlight, project, unproject, wrapLongitude
} from '../public/camera-flight.js';

const stLouis = { lat: 38.627, lng: -90.1994, zoom: 12 };
const chicago = { lat: 41.8781, lng: -87.6298, zoom: 12 };
const size = { x: 1000, y: 600 };
const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ''} ${actual} is not within ${tolerance} of ${expected}`);

test('the cinematic camera is opt-in: off unless it was turned on, under an atlas-query key', () => {
  assert.equal(cinematicPreference(null), false);
  assert.equal(cinematicPreference('junk'), false);
  assert.equal(cinematicPreference('on'), true);
  assert.equal(cinematicPreference('off'), false);
  assert.match(cinematicStorageKey, /^atlas-query-/);
});

test('reduced motion jumps, far moves fly when on, everything else stays ordinary', () => {
  assert.equal(cameraMode({ enabled: true, reducedMotion: true, far: true }), 'instant');
  assert.equal(cameraMode({ enabled: false, reducedMotion: true, far: false }), 'instant');
  assert.equal(cameraMode({ enabled: true, reducedMotion: false, far: true }), 'cinematic');
  assert.equal(cameraMode({ enabled: false, reducedMotion: false, far: true }), 'standard');
  assert.equal(cameraMode({ enabled: true, reducedMotion: false, far: false }), 'standard');
});

test('projects like Leaflet and round-trips', () => {
  const origin = project({ lat: 0, lng: 0 }, 0);
  near(origin.x, 128, 1e-9);
  near(origin.y, 128, 1e-9);
  const corner = project({ lat: 85.0511287798, lng: 180 }, 1);
  near(corner.x, 512, 1e-9);
  near(corner.y, 0, 1e-6);
  const back = unproject(project(stLouis, 12), 12);
  near(back.lat, stLouis.lat, 1e-9);
  near(back.lng, stLouis.lng, 1e-9);
});

test('measures great-circle distance', () => {
  near(distanceKm(stLouis, chicago), 422, 2, 'St. Louis to Chicago');
  assert.equal(distanceKm(stLouis, stLouis), 0);
  near(distanceKm({ lat: 0, lng: 179.5 }, { lat: 0, lng: 180.5 }), 111.2, 0.5, 'across the antimeridian');
});

test('a move is far only when the target is off screen or the zoom jumps past 4 levels', () => {
  const step = { ...stLouis, lng: stLouis.lng + 0.02 };
  assert.equal(isFarMove(stLouis, step, size), false, 'a hop within the view');
  assert.equal(isFarMove(stLouis, chicago, size), true, 'another city');
  assert.equal(isFarMove(stLouis, { ...stLouis, zoom: 16 }, size), false, 'zoom in 4 levels in place');
  assert.equal(isFarMove(stLouis, { ...stLouis, zoom: 17 }, size), true, 'zoom in 5 levels in place');
  assert.equal(isFarMove(stLouis, { ...stLouis, zoom: 5 }, size), true, 'zoom out to the continent');
  assert.equal(isFarMove(stLouis, chicago, { x: 0, y: 0 }), false, 'a hidden map never flies');
});

test('flight time grows with distance and stays in range', () => {
  assert.equal(flightDuration(0), 0.9);
  assert.equal(flightDuration(NaN), 0.9);
  near(flightDuration(100), 2.43, 0.01);
  assert.equal(flightDuration(20000), 3.6);
  assert.ok(flightDuration(5) < flightDuration(50));
  assert.ok(flightDuration(50) < flightDuration(500));
  assert.ok(flightDuration(50, 6) > flightDuration(50, 0));
});

test('eases out like Leaflet flyTo', () => {
  assert.equal(flightEase(0), 0);
  assert.equal(flightEase(1), 1);
  assert.equal(flightEase(-1), 0);
  assert.equal(flightEase(2), 1);
  near(flightEase(0.5), 1 - 0.5 ** 1.5, 1e-12);
  assert.ok(flightEase(0.5) > 0.5, 'front-loaded');
});

test('the readout starts at the camera, arcs out and lands on the target', () => {
  const plan = planFlight(stLouis, chicago, size);
  const start = flightReadout(plan, 0);
  near(start.lat, stLouis.lat, 1e-6);
  near(start.lng, stLouis.lng, 1e-6);
  near(start.zoom, stLouis.zoom, 1e-6);
  near(start.remainingKm, plan.km, 1e-3);
  const end = flightReadout(plan, 1);
  assert.deepEqual([end.lat, end.lng, end.zoom, end.remainingKm, end.progress], [chicago.lat, chicago.lng, 12, 0, 1]);
  const middle = flightReadout(plan, 0.5);
  assert.ok(middle.zoom < 10, `zooms out mid-flight (zoom ${middle.zoom})`);
  const late = flightReadout(plan, 0.999);
  near(late.lat, chicago.lat, 0.01);
  near(late.zoom, chicago.zoom, 0.05);
  let last = -1;
  let lastKm = Infinity;
  for (let t = 0; t < 1; t += 0.05) {
    const step = flightReadout(plan, t);
    assert.ok(step.progress >= last, 'never moves backwards');
    assert.ok(step.remainingKm <= lastKm + 1e-6, 'distance only counts down');
    last = step.progress;
    lastKm = step.remainingKm;
  }
});

test('a pure zoom flight keeps its center and changes zoom', () => {
  const plan = planFlight({ ...stLouis, zoom: 4 }, { ...stLouis, zoom: 14 }, size);
  const middle = flightReadout(plan, 0.5);
  near(middle.lat, stLouis.lat, 1e-6);
  assert.ok(middle.zoom > 4 && middle.zoom < 14);
});

test('formats fixed-width readouts', () => {
  assert.equal(formatLatitude(38.627), '38.6270° N');
  assert.equal(formatLatitude(-8.5), ' 8.5000° S');
  assert.equal(formatLongitude(-90.1994), ' 90.1994° W');
  assert.equal(formatLongitude(200), '160.0000° W');
  assert.equal(formatLatitude(1).length, formatLatitude(-45.12345).length);
  assert.equal(wrapLongitude(180), 180);
  assert.equal(wrapLongitude(-180), -180);
  assert.equal(wrapLongitude(540), 180);
  assert.equal(formatDistance(0), '0 m');
  assert.equal(formatDistance(0.4204), '420 m');
  assert.equal(formatDistance(12.345), '12.3 km');
  assert.equal(formatDistance(1234.6), '1,235 km');
});
