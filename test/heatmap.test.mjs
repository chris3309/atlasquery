import test from 'node:test';
import assert from 'node:assert/strict';
import { densityGrid, heatColor, heatPixels, heatPreference, heatRadius, heatRamp, heatStops, kernelWeight, normalizeDensity } from '../public/heatmap.js';

function cellAt(grid, x, y) {
  const col = Math.floor((x - grid.originX) / grid.cell);
  const row = Math.floor((y - grid.originY) / grid.cell);
  return grid.values[row * grid.cols + col];
}

test('radius grows with zoom within limits', () => {
  assert.equal(heatRadius(2), 12);
  assert.equal(heatRadius(9), 12);
  assert.equal(heatRadius(13), 24);
  assert.equal(heatRadius(19), 42);
  assert.ok(heatRadius(12) < heatRadius(14));
  assert.equal(heatRadius(NaN), 18);
});

test('kernel is 1 at the point and fades to 0 at the radius', () => {
  assert.equal(kernelWeight(0, 10), 1);
  assert.equal(kernelWeight(10, 10), 0);
  assert.equal(kernelWeight(25, 10), 0);
  assert.ok(kernelWeight(3, 10) > kernelWeight(6, 10));
  assert.ok(Math.abs(kernelWeight(5, 10) - 0.5625) < 1e-9);
  assert.equal(kernelWeight(1, 0), 0);
  assert.equal(kernelWeight(-1, 10), 0);
});

test('a single point peaks at its own cell and spreads symmetrically', () => {
  const grid = densityGrid([{ x: 50, y: 50 }], { width: 100, height: 100, radius: 20, cell: 4 });
  assert.equal(grid.originX, -20);
  assert.equal(grid.cols, Math.ceil(140 / 4));
  assert.equal(grid.count, 1);
  assert.equal(grid.max, 1);
  assert.equal(cellAt(grid, 50, 50), 1);
  assert.ok(cellAt(grid, 58, 50) > 0 && cellAt(grid, 58, 50) < 1);
  assert.equal(cellAt(grid, 58, 50), cellAt(grid, 42, 50));
  assert.equal(cellAt(grid, 50, 58), cellAt(grid, 50, 42));
  assert.equal(cellAt(grid, 80, 50), 0);
});

test('stacked points add up, and clusters outweigh lone results', () => {
  const cluster = Array.from({ length: 30 }, (_, index) => ({ x: 30 + (index % 3), y: 30 + (index % 2) }));
  const grid = densityGrid([...cluster, { x: 150, y: 150 }], { width: 200, height: 200, radius: 16, cell: 4 });
  assert.equal(grid.count, 31);
  assert.ok(grid.max >= 25);
  assert.ok(cellAt(grid, 31, 30) > cellAt(grid, 150, 150) * 20);
});

test('weights scale a point and invalid points are skipped', () => {
  const grid = densityGrid([{ x: 10, y: 10, weight: 3 }, { x: NaN, y: 4 }, null, { x: 5 }], { width: 40, height: 40, radius: 8, cell: 2 });
  assert.equal(grid.count, 1);
  assert.equal(grid.max, 3);
});

test('points just off screen still glow at the edge, far ones are ignored', () => {
  const grid = densityGrid([{ x: -10, y: 50 }, { x: 5000, y: 50 }], { width: 100, height: 100, radius: 20, cell: 4 });
  assert.equal(grid.count, 1);
  assert.ok(cellAt(grid, 0, 50) > 0);
});

test('empty input or zero radius yields an empty grid', () => {
  assert.equal(densityGrid([], { width: 50, height: 50, radius: 10 }).max, 0);
  assert.equal(densityGrid([{ x: 5, y: 5 }], { width: 50, height: 50, radius: 0 }).max, 0);
});

test('normalizes on a log scale to 0..1', () => {
  const normalized = normalizeDensity(Float32Array.from([0, 1, 10, 100]));
  assert.equal(normalized[0], 0);
  assert.ok(Math.abs(normalized[3] - 1) < 1e-6);
  assert.ok(normalized[1] > 0.1, 'a lone result stays visible beside a big cluster');
  assert.ok(normalized[1] < normalized[2] && normalized[2] < normalized[3]);
  assert.deepEqual([...normalizeDensity(Float32Array.from([0, 0]))], [0, 0]);
  assert.equal(normalizeDensity(Float32Array.from([2, 4]), 2)[1], 1);
});

test('hot ramp runs from transparent to white-hot with rising opacity', () => {
  assert.equal(heatColor(0)[3], 0);
  assert.deepEqual(heatColor(1), heatStops.at(-1)[1]);
  assert.deepEqual(heatColor(5), heatColor(1));
  assert.deepEqual(heatColor(-1), heatColor(0));
  assert.deepEqual(heatColor(NaN), heatColor(0));
  const middle = heatColor(0.55);
  assert.deepEqual(middle, heatStops.find(([stop]) => stop === 0.55)[1]);
  let previous = -1;
  for (let step = 0; step <= 20; step++) {
    const alpha = heatColor(step / 20)[3];
    assert.ok(alpha >= previous);
    previous = alpha;
  }
  const ramp = heatRamp(256);
  assert.equal(ramp.length, 1024);
  assert.deepEqual([...ramp.subarray(1020)], heatStops.at(-1)[1]);
  assert.equal(heatRamp(1).length, 8);
});

test('pixels color each cell by its normalized density', () => {
  const grid = densityGrid([{ x: 20, y: 20 }], { width: 40, height: 40, radius: 8, cell: 4 });
  const pixels = heatPixels(grid);
  assert.equal(pixels.length, grid.cols * grid.rows * 4);
  const col = Math.floor((20 - grid.originX) / grid.cell);
  const row = Math.floor((20 - grid.originY) / grid.cell);
  const peak = (row * grid.cols + col) * 4;
  assert.deepEqual([...pixels.subarray(peak, peak + 4)], heatStops.at(-1)[1]);
  assert.equal(pixels[3], 0, 'empty corners stay transparent');
});

test('the saved toggle is on only for "on"', () => {
  assert.equal(heatPreference('on'), true);
  assert.equal(heatPreference('off'), false);
  assert.equal(heatPreference(null), false);
  assert.equal(heatPreference('true'), false);
});
