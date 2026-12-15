import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MissingSurface, chooseLevel, wrapSquare, copernicusTileName, createProxyReader, createSurfaceTileLoader, demBucketUrl, demProxyUrl, validDemName
} from '../public/surface.js';
import { createTerrainSource, lineOfSight, tileSize, worldLatLon, worldPixel } from '../public/terrain.js';
import { demSourceUrl } from '../worker/index.js';
import { makeCog } from './fixtures/cog-writer.mjs';

test('names the Copernicus square that holds a point', () => {
  assert.equal(copernicusTileName(38.62, -90.19), 'Copernicus_DSM_COG_10_N38_00_W091_00_DEM');
  assert.equal(copernicusTileName(-0.5, -0.5), 'Copernicus_DSM_COG_10_S01_00_W001_00_DEM');
  assert.equal(copernicusTileName(0.2, 0.2, 90), 'Copernicus_DSM_COG_30_N00_00_E000_00_DEM');
  assert.equal(copernicusTileName(51.5, 179.9), 'Copernicus_DSM_COG_10_N51_00_E179_00_DEM');
  assert.equal(copernicusTileName(-33.9, 151.2), 'Copernicus_DSM_COG_10_S34_00_E151_00_DEM');
});

test('square longitudes wrap at the antimeridian', () => {
  assert.deepEqual([179.5, 180, 180.2, -180, -180.3, -181, 0.5, -0.5].map(wrapSquare), [179, -180, -180, -180, 179, 179, 0, -1]);
});

test('only real DEM file names map to addresses, and the app and its server agree on them', () => {
  const name = 'Copernicus_DSM_COG_10_N38_00_W091_00_DEM';
  assert.equal(demBucketUrl(name), `https://copernicus-dem-30m.s3.amazonaws.com/${name}/${name}.tif`);
  assert.equal(demBucketUrl('Copernicus_DSM_COG_30_N38_00_W091_00_DEM'),
    'https://copernicus-dem-90m.s3.amazonaws.com/Copernicus_DSM_COG_30_N38_00_W091_00_DEM/Copernicus_DSM_COG_30_N38_00_W091_00_DEM.tif');
  for (const candidate of [name, 'Copernicus_DSM_COG_30_S12_00_E045_00_DEM']) {
    assert.equal(demSourceUrl(demProxyUrl(candidate)), demBucketUrl(candidate));
  }
  for (const bad of ['../secret', 'Copernicus_DSM_COG_10_N38_00_W091_00_DEM/../x', 'Copernicus_DSM_COG_20_N38_00_W091_00_DEM', '']) {
    assert.equal(validDemName(bad), false);
    assert.throws(() => demBucketUrl(bad));
    assert.equal(demSourceUrl(`/api/dem/${bad}.tif`), null);
  }
});

test('picks the coarsest overview that is still fine enough for the map pixels', () => {
  const cog = { levels: [3600, 1800, 900, 450].map(width => ({ width, resolutionY: 1 / width })) };
  // Cells are about 31, 62, 124 and 247 m tall; a level fits when it is within 1.5× the map pixel size.
  assert.equal(chooseLevel(cog, 10).width, 3600);
  assert.equal(chooseLevel(cog, 30).width, 3600);
  assert.equal(chooseLevel(cog, 60).width, 1800);
  assert.equal(chooseLevel(cog, 100).width, 900);
  assert.equal(chooseLevel(cog, 400).width, 450);
});

// A fake Copernicus archive: every square is a 1° file whose heights follow one tilted plane,
// so interpolated heights can be checked exactly, across square edges too.
const plane = (lat, lon) => 1000 + 30 * lat + 20 * lon;
function archive({ missing = () => false, pixels = 60, surface = plane } = {}) {
  const requests = [];
  const files = new Map();
  const readRange = async (name, offset, length) => {
    requests.push(name);
    // Like the real archive, there is no square past ±180°.
    if (missing(name) || /E180_00|W181_00/.test(name)) throw new MissingSurface(name);
    if (!files.has(name)) {
      const [, lat, lon] = /_([NS]\d{2})_00_([EW]\d{3})_00_/.exec(name);
      const south = (lat[0] === 'S' ? -1 : 1) * Number(lat.slice(1));
      const west = (lon[0] === 'W' ? -1 : 1) * Number(lon.slice(1));
      const resolution = 1 / pixels;
      files.set(name, makeCog({
        width: pixels, height: pixels, tileWidth: 32, tileHeight: 32, west, north: south + 1, resolution, overviews: 1,
        value: (column, row, level) => {
          const scale = 2 ** level;
          // Overview pixels cover scale × scale full pixels; their centers sit accordingly.
          const lonCenter = west - resolution / 2 + (column + 0.5) * resolution * scale;
          const latCenter = south + 1 + resolution / 2 - (row + 0.5) * resolution * scale;
          return surface(latCenter, lonCenter);
        }
      }));
    }
    return files.get(name).slice(offset, offset + length);
  };
  return { readRange, requests };
}

function checkPlane(values, zoom, x, y, tolerance = 0.05) {
  let checked = 0;
  for (let py = 3; py < tileSize; py += 25) {
    for (let px = 3; px < tileSize; px += 25) {
      const { lat, lon } = worldLatLon(x * tileSize + px + 0.5, y * tileSize + py + 0.5, zoom);
      assert.ok(Math.abs(values[py * tileSize + px] - plane(lat, lon)) < tolerance, `height at ${lat.toFixed(3)}, ${lon.toFixed(3)}`);
      checked++;
    }
  }
  return checked;
}

test('samples surface heights for a map tile that spans several squares', async () => {
  const { readRange, requests } = archive();
  const loadTile = createSurfaceTileLoader(readRange);
  // A zoom 8 tile around St. Louis covers parts of four 1° squares.
  const zoom = 8;
  const { x, y } = worldPixel(38.62, -90.19, zoom);
  const tx = Math.floor(x / tileSize);
  const ty = Math.floor(y / tileSize);
  const values = await loadTile(zoom, tx, ty);
  assert.equal(values.length, tileSize * tileSize);
  assert.ok(checkPlane(values, zoom, tx, ty) > 50);
  assert.ok(requests.every(name => name.includes('_COG_10_')), 'only 30 m files were needed');
});

test('uses an overview when the map pixels are coarse', async () => {
  const { readRange } = archive({ pixels: 600 });
  const loadTile = createSurfaceTileLoader(readRange);
  // At zoom 8, map pixels are about 480 m, so the 2× overview (370 m) is enough.
  const zoom = 8;
  const { x, y } = worldPixel(38.62, -90.19, zoom);
  const values = await loadTile(zoom, Math.floor(x / tileSize), Math.floor(y / tileSize));
  checkPlane(values, zoom, Math.floor(x / tileSize), Math.floor(y / tileSize), 0.1);
});

test('falls back to 90 m where 30 m is missing, and reads open sea as sea level', async () => {
  const fallback = archive({ missing: name => name.includes('_COG_10_') });
  const zoom = 10;
  const { x, y } = worldPixel(40.2, 44.5, zoom);
  const tx = Math.floor(x / tileSize);
  const ty = Math.floor(y / tileSize);
  checkPlane(await createSurfaceTileLoader(fallback.readRange)(zoom, tx, ty), zoom, tx, ty);
  assert.ok(fallback.requests.some(name => name.includes('_COG_30_')));

  const sea = archive({ missing: () => true });
  const values = await createSurfaceTileLoader(sea.readRange)(zoom, tx, ty);
  assert.ok(values.every(value => value === 0));
});

test('interpolates across the antimeridian instead of toward sea level', async () => {
  // Heights that run smoothly across ±180°, as the land does in Fiji or Chukotka.
  const seam = (lat, lon) => 500 + 10 * lat + 40 * Math.cos(lon * Math.PI / 180);
  const { readRange, requests } = archive({ surface: seam });
  const loadTile = createSurfaceTileLoader(readRange);
  const zoom = 9;
  const ty = Math.floor(worldPixel(65, 179.9, zoom).y / tileSize);
  for (const tx of [2 ** zoom - 1, 0]) {
    const values = await loadTile(zoom, tx, ty);
    for (const py of [10, 128, 245]) {
      for (const px of tx === 0 ? [0, 1, 2] : [253, 254, 255]) {
        const { lat, lon } = worldLatLon(tx * tileSize + px + 0.5, ty * tileSize + py + 0.5, zoom);
        assert.ok(Math.abs(values[py * tileSize + px] - seam(lat, lon)) < 0.5, `height at ${lat.toFixed(3)}, ${lon.toFixed(4)}`);
      }
    }
  }
  assert.ok(requests.every(name => !/E180_00|W181_00/.test(name)), 'no squares past ±180° were asked for');
});

test('surface tiles feed the existing line of sight math', async () => {
  const { readRange } = archive();
  const source = createTerrainSource(createSurfaceTileLoader(readRange), { elevations: true });
  const { samples } = await source.profile({ lat: 38.6, lon: -90.3 }, { lat: 38.65, lon: -90.1 });
  const first = samples[0];
  assert.ok(Math.abs(first.elevation - plane(38.6, -90.3)) < 0.5);
  const result = lineOfSight(samples, { observerHeight: 2, targetHeight: 0 });
  assert.equal(typeof result.visible, 'boolean');
});

test('the terrain source refuses elevation tiles of the wrong size', async () => {
  const source = createTerrainSource(async () => new Float32Array(10), { elevations: true });
  await assert.rejects(source.tile(10, 1, 1), /unexpected size/);
});

test('the proxy reader asks the app server for byte ranges', async () => {
  const calls = [];
  const respond = (status, body = new Uint8Array(0)) => async (url, init) => {
    calls.push([url, init.headers.Range]);
    return new Response(status === 404 ? 'missing' : body, { status });
  };
  const name = 'Copernicus_DSM_COG_10_N38_00_W091_00_DEM';
  const bytes = Uint8Array.from([1, 2, 3, 4]);
  assert.deepEqual([...await createProxyReader({ fetchImpl: respond(206, bytes) })(name, 100, 4)], [1, 2, 3, 4]);
  assert.deepEqual(calls[0], [`/api/dem/${name}.tif`, 'bytes=100-103']);
  assert.deepEqual([...await createProxyReader({ fetchImpl: respond(200, Uint8Array.from([0, 1, 2, 3, 4, 5])) })(name, 2, 3)], [2, 3, 4]);
  await assert.rejects(createProxyReader({ fetchImpl: respond(404) })(name, 0, 4), MissingSurface);
  await assert.rejects(createProxyReader({ fetchImpl: respond(429) })(name, 0, 4), /HTTP 429/);
});
