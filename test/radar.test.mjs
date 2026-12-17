import assert from 'node:assert/strict';
import test from 'node:test';
import {
  amberMix, beamAngle, boundsCenter, ease, mixColor, normalizeAngle, parseHexColor, pingFrame, pingSchedule,
  pulseLevel, radarPreference, radarStorageKey, radarTiming, ringRadii, sweepLevel
} from '../public/radar.js';

const close = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≈ ${expected}`);

test('the sweep is opt-in: off unless turned on, under an atlas-query key', () => {
  assert.match(radarStorageKey, /^atlas-query-/);
  assert.equal(radarPreference(null), false);
  assert.equal(radarPreference('junk'), false);
  assert.equal(radarPreference('on'), true);
  assert.equal(radarPreference('off'), false);
});

test('bounds center handles ordinary boxes, the antimeridian and bad input', () => {
  assert.deepEqual(boundsCenter([38, -91, 39, -90]), [38.5, -90.5]);
  assert.deepEqual(boundsCenter([-20, 170, -10, -170]), [-15, 180]);
  assert.deepEqual(boundsCenter([-20, 175, -10, -165]), [-15, -175]);
  assert.equal(boundsCenter(null), null);
  assert.equal(boundsCenter([1, 2, 3]), null);
  assert.equal(boundsCenter([1, 2, NaN, 4]), null);
});

test('easing matches cubic-bezier(.2,.8,.2,1) at its ends and rises quickly', () => {
  assert.equal(ease(0), 0);
  assert.equal(ease(1), 1);
  assert.equal(ease(-1), 0);
  assert.equal(ease(2), 1);
  assert.ok(ease(.25) > .5, 'fast start');
  let last = 0;
  for (let t = .05; t <= 1; t += .05) {
    const value = ease(t);
    assert.ok(value >= last - 1e-9, 'monotonic');
    last = value;
  }
});

test('the beam starts north and turns clockwise once per period', () => {
  close(beamAngle(0), normalizeAngle(-Math.PI / 2));
  close(beamAngle(radarTiming.period / 4), 0);
  close(beamAngle(radarTiming.period / 2), Math.PI / 2);
  close(beamAngle(radarTiming.period), beamAngle(0));
  close(beamAngle(NaN), beamAngle(0));
  close(beamAngle(-500), beamAngle(0));
});

test('normalizeAngle wraps into one turn', () => {
  close(normalizeAngle(-Math.PI / 2), Math.PI * 1.5);
  close(normalizeAngle(Math.PI * 5), Math.PI);
  close(normalizeAngle(0), 0);
});

test('ring radii reach the farthest corner and are evenly spaced', () => {
  const { radius, rings } = ringRadii(800, 600, { x: 400, y: 300 });
  close(radius, 500);
  assert.equal(rings.length, 5);
  close(rings.at(-1), 500);
  rings.forEach((ring, index) => close(ring, 100 * (index + 1)));
});

test('ring radii grow with the map and keep a sensible count', () => {
  const small = ringRadii(320, 240, { x: 160, y: 120 });
  assert.equal(small.rings.length, 3, 'at least three rings');
  const large = ringRadii(3000, 2000, { x: 1500, y: 1000 });
  assert.equal(large.rings.length, 7, 'at most seven rings');
  assert.ok(large.radius > small.radius);
  const corner = ringRadii(800, 600, { x: 0, y: 0 });
  close(corner.radius, 1000);
});

test('ring radii cap an off-screen center at the diagonal', () => {
  const { radius } = ringRadii(800, 600, { x: -5000, y: 300 });
  close(radius, 1000);
});

test('ring radii are empty for a hidden map or a missing center', () => {
  assert.deepEqual(ringRadii(0, 600, { x: 1, y: 1 }), { radius: 0, rings: [] });
  assert.deepEqual(ringRadii(800, 600, null), { radius: 0, rings: [] });
});

test('pings start nearest first, like a wave leaving the center', () => {
  const center = { x: 500, y: 500 };
  const points = [{ x: 900, y: 500 }, { x: 520, y: 500 }, { x: 700, y: 500 }];
  const { pings, skipped, duration } = pingSchedule(points, center, { width: 1000, height: 1000, angle: 0 });
  assert.deepEqual(pings.map(ping => ping.index), [1, 2, 0]);
  assert.equal(skipped, 0);
  assert.ok(pings[0].delay >= radarTiming.pingDelay);
  assert.equal(duration, pings.at(-1).delay + radarTiming.ping);
  assert.ok(pings.at(-1).delay <= radarTiming.pingDelay + radarTiming.spread);
});

test('pings at the same range follow the beam around clockwise', () => {
  const center = { x: 500, y: 500 };
  // With the beam pointing north, east comes a quarter turn later, south half, west three quarters.
  const points = [{ x: 400, y: 500 }, { x: 500, y: 600 }, { x: 600, y: 500 }, { x: 500, y: 400 }];
  const { pings } = pingSchedule(points, center, { width: 1000, height: 1000, angle: beamAngle(0) });
  assert.deepEqual(pings.map(ping => ping.index), [3, 2, 1, 0]);
});

test('pings are capped at the nearest results and skip the ones off screen', () => {
  const center = { x: 500, y: 500 };
  const points = Array.from({ length: 300 }, (_, index) => ({ x: 500 + index, y: 500 }));
  points.push({ x: -400, y: 500 }, null, { x: NaN, y: 1 });
  const { pings, skipped } = pingSchedule(points, center, { width: 1000, height: 1000, max: 200 });
  assert.equal(pings.length, 200);
  assert.equal(skipped, points.length - 200);
  assert.ok(pings.every(ping => ping.index < 200), 'the nearest 200 ping');
});

test('ping schedules handle empty input and a point exactly at the center', () => {
  assert.deepEqual(pingSchedule([], { x: 0, y: 0 }), { pings: [], skipped: 0, duration: 0 });
  assert.deepEqual(pingSchedule([{ x: 1, y: 1 }], null), { pings: [], skipped: 1, duration: 0 });
  const { pings } = pingSchedule([{ x: 10, y: 10 }], { x: 10, y: 10 }, { width: 20, height: 20 });
  assert.equal(pings.length, 1);
  assert.equal(pings[0].delay, radarTiming.pingDelay);
});

test('a ping ring expands and fades over its life', () => {
  assert.equal(pingFrame(-1), null);
  assert.equal(pingFrame(radarTiming.ping + 1), null);
  const start = pingFrame(0);
  const middle = pingFrame(radarTiming.ping / 2);
  const end = pingFrame(radarTiming.ping);
  assert.ok(start.radius < middle.radius && middle.radius < end.radius);
  assert.ok(start.alpha > middle.alpha && middle.alpha > end.alpha);
  close(end.alpha, 0);
  assert.equal(end.dot, 0);
});

test('the sweep fades in, then fades out on results or after an amber hold on errors', () => {
  const t = radarTiming;
  assert.equal(sweepLevel(0, { startedAt: 0 }), 0);
  assert.equal(sweepLevel(t.fadeIn, { startedAt: 0 }), 1);
  assert.equal(sweepLevel(5000, { startedAt: 0, outcome: 'scan' }), 1);
  assert.equal(sweepLevel(5000 + t.fadeOut, { startedAt: 0, endedAt: 5000, outcome: 'found' }), 0);
  const midFade = sweepLevel(5000 + t.fadeOut / 2, { startedAt: 0, endedAt: 5000, outcome: 'found' });
  assert.ok(midFade > 0 && midFade < 1);
  assert.equal(sweepLevel(5000 + t.failHold, { startedAt: 0, endedAt: 5000, outcome: 'fail' }), 1, 'amber holds before fading');
  assert.equal(sweepLevel(5000 + t.fail, { startedAt: 0, endedAt: 5000, outcome: 'fail' }), 0);
});

test('the error color turns from teal to amber during the hold', () => {
  assert.equal(amberMix(100, null), 0);
  assert.equal(amberMix(100, 100), 0);
  assert.equal(amberMix(100 + radarTiming.failHold, 100), 1);
  assert.deepEqual(mixColor([0, 0, 0], [200, 100, 50], .5), [100, 50, 25]);
  assert.deepEqual(mixColor([0, 0, 0], [200, 100, 50], 2), [200, 100, 50]);
});

test('the reduced-motion pulse breathes between its low point and full strength', () => {
  close(pulseLevel(0), .45);
  close(pulseLevel(radarTiming.pulse / 2), 1);
  close(pulseLevel(radarTiming.pulse), .45);
  assert.equal(pulseLevel(NaN), 1);
});

test('hex colors parse in long and short forms, with a fallback', () => {
  assert.deepEqual(parseHexColor(' #5ce4c8 '), [92, 228, 200]);
  assert.deepEqual(parseHexColor('#fff'), [255, 255, 255]);
  assert.deepEqual(parseHexColor('teal', [1, 2, 3]), [1, 2, 3]);
  assert.deepEqual(parseHexColor(undefined), [92, 228, 200]);
});
