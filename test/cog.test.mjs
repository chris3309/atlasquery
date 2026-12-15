import test from 'node:test';
import assert from 'node:assert/strict';
import { openCog, readCogTile, undoFloatPredictor } from '../public/cog.js';
import { makeCog, rangeReader } from './fixtures/cog-writer.mjs';

const value = (column, row, level) => 100 + column * 0.5 - row * 0.25 + level * 1000;

test('reads the georeference and overview levels of a Copernicus-style file', async () => {
  const bytes = makeCog({ width: 40, height: 30, west: -91, north: 39, resolution: 0.025, overviews: 2, value });
  const cog = await openCog(rangeReader(bytes));
  // Pixel-is-point: the tiepoint is the corner pixel's center, so the outer edge sits half a pixel beyond it.
  assert.ok(Math.abs(cog.west - (-91.0125)) < 1e-9);
  assert.ok(Math.abs(cog.north - 39.0125) < 1e-9);
  assert.ok(Math.abs(cog.east - (-90.0125)) < 1e-9);
  assert.ok(Math.abs(cog.south - 38.2625) < 1e-9);
  assert.deepEqual(cog.levels.map(level => [level.width, level.height, level.tilesAcross, level.tilesDown]), [[40, 30, 3, 2], [20, 15, 2, 1], [10, 8, 1, 1]]);
  assert.ok(Math.abs(cog.levels[1].resolutionX - 0.05) < 1e-12);
});

test('treats a pixel-is-area tiepoint as the outer corner', async () => {
  const bytes = makeCog({ width: 16, height: 16, west: 10, north: 50, resolution: 0.1, rasterType: 1, value });
  const cog = await openCog(rangeReader(bytes));
  assert.equal(cog.west, 10);
  assert.equal(cog.north, 50);
});

test('decodes deflate tiles with the floating point predictor, edge tiles included', async () => {
  const bytes = makeCog({ width: 40, height: 30, west: 0, north: 1, resolution: 0.025, overviews: 1, value });
  const reader = rangeReader(bytes);
  const cog = await openCog(reader);
  const [full, overview] = cog.levels;
  const edge = await readCogTile(cog, full, 2, 1, reader);
  assert.equal(edge.length, 16 * 16);
  assert.equal(edge[0], value(32, 16, 0));
  assert.equal(edge[3 * 16 + 7], value(39, 19, 0));
  assert.equal(edge[3 * 16 + 8], 0, 'padding beyond the image edge');
  const small = await readCogTile(cog, overview, 1, 0, reader);
  assert.equal(small[2 * 16 + 1], value(17, 2, 1));
  assert.equal(await readCogTile(cog, full, 5, 0, reader), null, 'outside the image');
});

test('reads uncompressed tiles without a predictor', async () => {
  const bytes = makeCog({ width: 20, height: 20, west: 0, north: 1, resolution: 0.05, predictor: 1, compression: 1, value });
  const reader = rangeReader(bytes);
  const cog = await openCog(reader);
  const tile = await readCogTile(cog, cog.levels[0], 1, 1, reader);
  assert.equal(tile[0], value(16, 16, 0));
});

test('reads more of the file when the header is longer than the first range', async () => {
  const bytes = makeCog({ width: 16, height: 16, west: 0, north: 1, resolution: 0.0625, ifdOffset: 20000, value });
  const log = [];
  const cog = await openCog(rangeReader(bytes, log));
  assert.equal(cog.levels[0].width, 16);
  assert.ok(log.length >= 2, 'a second range request followed the first');
});

test('refuses files it cannot read', async () => {
  await assert.rejects(openCog(async () => new TextEncoder().encode('<html>not a tiff</html>')), /not a TIFF/);
  const bytes = makeCog({ width: 16, height: 16, west: 0, north: 1, resolution: 0.0625, value });
  // Turn the sample format into unsigned integers.
  const view = new DataView(bytes.buffer);
  const count = view.getUint16(8, true);
  for (let index = 0; index < count; index++) {
    const at = 10 + index * 12;
    if (view.getUint16(at, true) === 339) view.setUint16(at + 8, 1, true);
  }
  await assert.rejects(openCog(rangeReader(bytes)), /32-bit float/);
});

test('undoes the floating point predictor', () => {
  // Two samples, 1.5 and -2, as big-endian byte planes, then differenced along the row.
  const planes = [0x3f, 0xc0, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00];
  for (let index = planes.length - 1; index > 0; index--) planes[index] = (planes[index] - planes[index - 1]) & 255;
  assert.deepEqual([...undoFloatPredictor(Uint8Array.from(planes), 2, 1)], [1.5, -2]);
});
