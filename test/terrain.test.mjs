import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeViewshed, createTerrainSource, curvatureDrop, decodeTerrarium, distanceBetween, lineOfSight, metersPerPixel,
  sampleGrid, terrariumElevation, viewshedBounds, viewshedPixels, viewshedVisibility, viewshedZoom, worldLatLon, worldPixel
} from '../public/terrain.js';

const encode = meters => {
  const value = meters + 32768;
  const red = Math.floor(value / 256);
  const green = Math.floor(value - red * 256);
  return [red, green, Math.round((value - red * 256 - green) * 256)];
};

function flatGrid(size, meters, elevation = () => 0) {
  const elevations = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) elevations[y * size + x] = elevation(x, y);
  return { width: size, height: size, elevations, metersPerPixel: meters, zoom: 12, originX: 0, originY: 0 };
}

test('decodes Terrarium pixels and raises the sea floor to sea level', () => {
  assert.equal(terrariumElevation(128, 0, 0), 0);
  assert.equal(terrariumElevation(...encode(1234.5)), 1234.5);
  const rgba = new Uint8ClampedArray([...encode(-40), 255, ...encode(88), 255]);
  assert.deepEqual([...decodeTerrarium(rgba)], [0, 88]);
  assert.deepEqual([...decodeTerrarium(rgba, false)], [-40, 88]);
});

test('converts between coordinates and Web Mercator pixels', () => {
  for (const [lat, lon] of [[37.77, -122.43], [-33.86, 151.2], [0, 0], [60.1, 24.9]]) {
    const { x, y } = worldPixel(lat, lon, 13);
    const back = worldLatLon(x, y, 13);
    assert.ok(Math.abs(back.lat - lat) < 1e-9 && Math.abs(back.lon - lon) < 1e-9);
  }
  assert.deepEqual(worldPixel(0, 0, 0), { x: 128, y: 128 });
  assert.ok(Math.abs(metersPerPixel(0, 0) - 156368.1) < 1);
  assert.ok(Math.abs(distanceBetween({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }) - 111195) < 1);
});

test('chooses a terrain zoom that keeps the viewshed grid small', () => {
  assert.equal(viewshedZoom(37.77, 5000), 13);
  assert.equal(viewshedZoom(37.77, 20000), 11);
  assert.equal(viewshedZoom(37.77, 100), 15);
  for (const radius of [500, 5000, 25000]) {
    const zoom = viewshedZoom(52, radius);
    assert.ok(radius / metersPerPixel(52, zoom) <= 384);
  }
});

test('models Earth curvature with refraction', () => {
  assert.ok(Math.abs(curvatureDrop(10000) - 6.83) < 0.01);
  assert.equal(curvatureDrop(10000, 0), 10000 ** 2 / (2 * 6371008.8));
});

test('samples a grid bilinearly between pixel centers', () => {
  const grid = flatGrid(4, 10, x => x * 10);
  assert.equal(sampleGrid(grid, 1.5, 1.5), 10);
  assert.equal(sampleGrid(grid, 2, 2), 15);
  assert.equal(sampleGrid(grid, 0, 0), 0);
});

test('sees everything on a flat plane without curvature', () => {
  const grid = flatGrid(101, 10);
  const view = computeViewshed(grid, { observerX: 50.5, observerY: 50.5, radius: 400, observerHeight: 1.7, targetHeight: 0, curvature: false });
  assert.equal(view.visibleShare, 1);
  assert.equal(view.cells[50 * 101 + 95], 0);
  assert.equal(view.cells[50 * 101 + 90], 2);
  assert.ok(Math.abs(view.totalArea - Math.PI * 400 ** 2) / (Math.PI * 400 ** 2) < 0.03);
});

test('hides ground behind a ridge but not the ground in front of it', () => {
  const grid = flatGrid(101, 10, x => x === 60 ? 50 : 0);
  const view = computeViewshed(grid, { observerX: 50.5, observerY: 50.5, radius: 400, observerHeight: 2, targetHeight: 0, curvature: false });
  const at = (x, y) => view.cells[y * 101 + x];
  assert.equal(at(55, 50), 2);
  assert.equal(at(60, 50), 2);
  assert.equal(at(70, 50), 1);
  assert.equal(at(40, 50), 2);
  const tall = computeViewshed(grid, { observerX: 50.5, observerY: 50.5, radius: 400, observerHeight: 2, targetHeight: 200, curvature: false });
  assert.equal(tall.cells[50 * 101 + 70], 2);
  assert.ok(view.visibleShare < tall.visibleShare);
});

test('drops ground below the horizon at long range', () => {
  const grid = flatGrid(301, 100);
  const view = computeViewshed(grid, { observerX: 150.5, observerY: 150.5, radius: 15000, observerHeight: 1.7, targetHeight: 0 });
  assert.equal(view.cells[150 * 301 + 180], 2);
  assert.equal(view.cells[150 * 301 + 280], 1);
  const ship = computeViewshed(grid, { observerX: 150.5, observerY: 150.5, radius: 15000, observerHeight: 1.7, targetHeight: 30 });
  assert.equal(ship.cells[150 * 301 + 280], 2);
});

test('rejects observers outside the grid and impossible heights', () => {
  const grid = flatGrid(10, 10);
  assert.throws(() => computeViewshed(grid, { observerX: 20, observerY: 5, radius: 50, observerHeight: 2, targetHeight: 0 }), /outside/);
  assert.throws(() => computeViewshed(grid, { observerX: 5, observerY: 5, radius: 50, observerHeight: -1, targetHeight: 0 }), /Eye height/);
  assert.throws(() => computeViewshed(grid, { observerX: 5, observerY: 5, radius: 50000, observerHeight: 2, targetHeight: 0 }), /25 km/);
});

test('colors and locates the cropped viewshed', () => {
  const grid = { ...flatGrid(100, 10), zoom: 14, originX: 2620 * 256, originY: 6332 * 256 };
  const view = computeViewshed(grid, { observerX: 50.5, observerY: 50.5, radius: 100, observerHeight: 2, targetHeight: 0 });
  const width = view.crop.x1 - view.crop.x0;
  const pixels = viewshedPixels(view, grid.width);
  assert.equal(pixels.length, width * (view.crop.y1 - view.crop.y0) * 4);
  assert.deepEqual([...pixels.slice(0, 4)], [0, 0, 0, 0]);
  const center = ((50 - view.crop.y0) * width + 50 - view.crop.x0) * 4;
  assert.deepEqual([...pixels.slice(center, center + 4)], [92, 228, 200, 118]);
  const [[south, west], [north, east]] = viewshedBounds(grid, view);
  assert.ok(south < north && west < east);
  const middle = worldLatLon(grid.originX + 50.5, grid.originY + 50.5, 14);
  assert.equal(viewshedVisibility(grid, view, middle), true);
  assert.equal(viewshedVisibility(grid, view, { lat: middle.lat, lon: middle.lon + 360 }), true);
  assert.equal(viewshedVisibility(grid, view, { lat: north + 1, lon: middle.lon }), null);
});

test('checks a line of sight and reports the hidden height', () => {
  const profile = [0, 1000, 2000, 3000, 4000].map(distance => ({ distance, elevation: distance === 2000 ? 60 : 0 }));
  const blocked = lineOfSight(profile, { observerHeight: 2, targetHeight: 10, curvature: false });
  assert.equal(blocked.visible, false);
  assert.equal(blocked.firstBlock, 2);
  assert.equal(blocked.blocker, 2);
  assert.ok(Math.abs(blocked.neededHeight - 118) < 1e-9);
  assert.ok(blocked.clearance < 0);
  const clear = lineOfSight(profile, { observerHeight: 2, targetHeight: 130, curvature: false });
  assert.equal(clear.visible, true);
  assert.equal(clear.blocker, null);
  assert.ok(clear.clearance > 0);
  const neighbors = lineOfSight([{ distance: 0, elevation: 5 }, { distance: 30, elevation: 9 }], { observerHeight: 1.7, targetHeight: 0 });
  assert.equal(neighbors.visible, true);
  assert.equal(neighbors.neededHeight, 0);
});

test('curvature hides a distant target on level ground', () => {
  const profile = Array.from({ length: 41 }, (_, index) => ({ distance: index * 500, elevation: 0 }));
  assert.equal(lineOfSight(profile, { observerHeight: 1.7, targetHeight: 0 }).visible, false);
  assert.equal(lineOfSight(profile, { observerHeight: 1.7, targetHeight: 0, curvature: false }).visible, true);
  assert.equal(lineOfSight(profile, { observerHeight: 1.7, targetHeight: 20 }).visible, true);
  assert.ok(Math.abs(lineOfSight(profile, { observerHeight: 1.7, targetHeight: 0 }).neededHeight - 15.38) < 0.01);
});

function tileLoader(elevation) {
  const calls = [];
  const load = async (zoom, x, y) => {
    calls.push(`${zoom}/${x}/${y}`);
    const rgba = new Uint8ClampedArray(256 * 256 * 4);
    for (let row = 0; row < 256; row++) {
      for (let column = 0; column < 256; column++) {
        rgba.set([...encode(elevation(zoom, x * 256 + column, y * 256 + row)), 255], (row * 256 + column) * 4);
      }
    }
    return rgba;
  };
  return { calls, load };
}

test('stitches terrain tiles into a grid around the observer', async () => {
  const { calls, load } = tileLoader((zoom, x, y) => (x % 1000) + (y % 7));
  const source = createTerrainSource(load);
  const center = { lat: 37.7544, lon: -122.4477 };
  const grid = await source.grid(center, 5000);
  assert.equal(grid.zoom, 13);
  assert.ok(grid.tiles <= 16);
  assert.equal(calls.length, grid.tiles);
  const world = worldPixel(center.lat, center.lon, 13);
  const x = Math.floor(world.x);
  const y = Math.floor(world.y);
  assert.equal(grid.elevations[(y - grid.originY) * grid.width + x - grid.originX], (x % 1000) + (y % 7));
  assert.ok(Math.abs(grid.observerX - (world.x - grid.originX)) < 1e-9);
  await source.grid(center, 5000);
  assert.equal(calls.length, grid.tiles, 'tiles are cached');
});

test('wraps tile columns across the antimeridian', async () => {
  const { calls, load } = tileLoader(() => 3);
  const source = createTerrainSource(load);
  const grid = await source.grid({ lat: -17.7, lon: 179.99 }, 2000);
  const columns = calls.map(key => Number(key.split('/')[1]));
  assert.ok(columns.includes(0) && columns.some(column => column > 1000));
  assert.ok(grid.elevations.every(value => value === 3));
});

test('drops a failed tile from the cache so it can be retried', async () => {
  let fail = true;
  const source = createTerrainSource(async () => {
    if (fail) throw new Error('offline');
    return new Uint8ClampedArray(256 * 256 * 4).fill(128);
  });
  await assert.rejects(source.tile(10, 1, 1), /offline/);
  fail = false;
  assert.equal((await source.tile(10, 1, 1))[0], 128 * 256 + 128 + 0.5 - 32768);
});

test('samples a profile between two points', async () => {
  const { load } = tileLoader((zoom, x) => x / 2 ** zoom);
  const source = createTerrainSource(load);
  const from = { lat: 46.5, lon: 7.9 };
  const to = { lat: 46.55, lon: 8.0 };
  const result = await source.profile(from, to);
  assert.equal(result.samples[0].distance, 0);
  assert.ok(Math.abs(result.samples.at(-1).distance - distanceBetween(from, to)) < 1e-6);
  assert.ok(result.samples.length > 100 && result.samples.length <= 1500);
  const rising = result.samples.every((sample, index) => !index || sample.elevation >= result.samples[index - 1].elevation - 1e-6);
  assert.ok(rising);
  await assert.rejects(source.profile(from, from), /away from the observer/);
  await assert.rejects(source.profile(from, { lat: 48, lon: 9 }), /100 km/);
  await assert.rejects(source.profile(from, { lat: 89, lon: 9 }), /84°/);
});
