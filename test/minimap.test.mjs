import test from 'node:test';
import assert from 'node:assert/strict';
import { clampToFrame, densityDots, dragCenter, isClick, keyPan, maxMercatorLatitude, minimapExpanded, minimapStorageKey, minimapZoom, onBox, panTarget, viewportBox } from '../public/minimap.js';

test('overview zoom sits five levels out, on whole levels, within limits', () => {
  assert.equal(minimapZoom(13), 8);
  assert.equal(minimapZoom(12.6), 7);
  assert.equal(minimapZoom(5), 0);
  assert.equal(minimapZoom(2), 0);
  assert.equal(minimapZoom(19), 13);
  assert.equal(minimapZoom(NaN), 0);
  assert.equal(minimapZoom(10, { offset: 3, max: 6 }), 6);
  assert.equal(minimapZoom(3, { min: 1 }), 1);
});

test('the overview starts folded on every screen unless this browser opened it', () => {
  assert.equal(minimapStorageKey.startsWith('atlas-query-'), true);
  assert.equal(minimapExpanded('expanded', 800), true);
  assert.equal(minimapExpanded('collapsed', 1800), false);
  assert.equal(minimapExpanded(null, 1440), false);
  assert.equal(minimapExpanded(null, 1000), false);
  assert.equal(minimapExpanded('junk', undefined), false);
});

test('viewport box follows the main bounds and keeps its true center', () => {
  const box = viewportBox({ x: 80, y: 50 }, { x: 120, y: 80 }, { x: 200, y: 140 });
  assert.deepEqual(box, { left: 80, top: 50, width: 40, height: 30, centerX: 100, centerY: 65, clipped: false });
  const sized = viewportBox({ x: 0, y: 0 }, { x: 20, y: 20 }, { width: 50, height: 50 });
  assert.equal(sized.width, 20);
});

test('a tiny viewport box grows around its center to stay grabbable', () => {
  const box = viewportBox({ x: 99, y: 69 }, { x: 101, y: 71 }, { x: 200, y: 140 }, { minSize: 12 });
  assert.equal(box.width, 12);
  assert.equal(box.height, 12);
  assert.equal(box.left, 94);
  assert.equal(box.top, 64);
  assert.equal(box.centerX, 100);
});

test('a viewport larger than the overview is clipped just outside the frame', () => {
  const box = viewportBox({ x: -300, y: -200 }, { x: 500, y: 340 }, { x: 200, y: 140 }, { overflow: 3 });
  assert.equal(box.clipped, true);
  assert.equal(box.left, -3);
  assert.equal(box.top, -3);
  assert.equal(box.width, 206);
  assert.equal(box.height, 146);
  assert.equal(box.centerX, 100);
  assert.equal(box.centerY, 70);
});

test('viewport box rejects missing or empty input', () => {
  assert.equal(viewportBox(null, { x: 1, y: 1 }, { x: 10, y: 10 }), null);
  assert.equal(viewportBox({ x: 0, y: 0 }, { x: 1, y: NaN }, { x: 10, y: 10 }), null);
  assert.equal(viewportBox({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 10 }), null);
});

test('hit test on the box has slack for small boxes', () => {
  const box = { left: 50, top: 50, width: 12, height: 12 };
  assert.equal(onBox({ x: 55, y: 55 }, box), true);
  assert.equal(onBox({ x: 47, y: 55 }, box), true);
  assert.equal(onBox({ x: 40, y: 55 }, box), false);
  assert.equal(onBox({ x: 55, y: 55 }, null), false);
});

test('short presses are clicks, longer moves are drags', () => {
  assert.equal(isClick({ x: 10, y: 10 }, { x: 12, y: 13 }), true);
  assert.equal(isClick({ x: 10, y: 10 }, { x: 15, y: 10 }), false);
  assert.equal(isClick({ x: 10, y: 10 }, { x: 15, y: 10 }, 6), true);
  assert.equal(isClick({ x: 10, y: 10 }, null), false);
});

test('dragging moves the center with the pointer and stays inside the frame', () => {
  const size = { x: 200, y: 140 };
  assert.deepEqual(dragCenter({ x: 100, y: 70 }, { x: 104, y: 72 }, { x: 124, y: 62 }, size), { x: 120, y: 60 });
  assert.deepEqual(dragCenter({ x: 100, y: 70 }, { x: 100, y: 70 }, { x: 900, y: -400 }, size), { x: 200, y: 0 });
  assert.deepEqual(clampToFrame({ x: -5, y: 300 }, { width: 50, height: 40 }), { x: 0, y: 40 });
  assert.deepEqual(clampToFrame({ x: -5, y: 300 }, null), { x: -5, y: 300 });
});

test('click target keeps latitude on the map and longitude unwrapped', () => {
  assert.deepEqual(panTarget({ lat: 38.6, lng: -90.2 }), { lat: 38.6, lng: -90.2 });
  assert.deepEqual(panTarget({ lat: 89, lng: 200 }), { lat: maxMercatorLatitude, lng: 200 });
  assert.deepEqual(panTarget({ lat: -91, lng: -10 }), { lat: -maxMercatorLatitude, lng: -10 });
  assert.equal(panTarget({ lat: 'x', lng: 0 }), null);
  assert.equal(panTarget(null), null);
});

test('arrow keys pan by a third of the main map', () => {
  const size = { x: 900, y: 600 };
  assert.deepEqual(keyPan('ArrowLeft', size), { x: -300, y: 0 });
  assert.deepEqual(keyPan('ArrowDown', size), { x: 0, y: 200 });
  assert.equal(keyPan('Enter', size), null);
  assert.equal(keyPan('ArrowUp', null), null);
});

test('density dots bin results, brightest first, capped', () => {
  const size = { x: 40, y: 40 };
  const points = [
    { x: 1, y: 1 }, { x: 2, y: 3 }, { x: 3, y: 2 }, { x: 2, y: 2 },
    { x: 20, y: 20 },
    { x: 50, y: 5 }, { x: -1, y: 5 }, { x: NaN, y: 1 }, null
  ];
  const dots = densityDots(points, size, { cell: 4 });
  assert.equal(dots.length, 2);
  assert.equal(dots[0].count, 4);
  assert.equal(dots[0].x, 2);
  assert.equal(dots[0].y, 2);
  assert.equal(dots[0].intensity, 1);
  assert.equal(dots[1].count, 1);
  assert.ok(Math.abs(dots[1].intensity - (0.4 + 0.6 * 0.5)) < 1e-9);
  assert.equal(densityDots(points, size, { maxDots: 1 }).length, 1);
  assert.deepEqual(densityDots(points, { x: 0, y: 10 }), []);
  assert.deepEqual(densityDots(undefined, size), []);
});

test('density dots stay few for many stacked results', () => {
  const points = Array.from({ length: 5000 }, (_, index) => ({ x: (index * 7) % 200, y: (index * 13) % 140 }));
  const dots = densityDots(points, { x: 200, y: 140 }, { cell: 4, maxDots: 300 });
  assert.ok(dots.length <= 300);
  assert.ok(dots.every(dot => dot.intensity >= 0.4 && dot.intensity <= 1));
  assert.ok(dots[0].count >= dots.at(-1).count);
});
