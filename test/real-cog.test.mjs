import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openCog, readCogTile } from '../public/cog.js';
import { MissingSurface, createSurfaceTileLoader } from '../public/surface.js';
import { tileSize, worldLatLon, worldPixel } from '../public/terrain.js';

// The header and smallest overview of the real GLO-90 file for eastern Oʻahu (see fixtures/README.md).
const name = 'Copernicus_DSM_COG_30_N21_00_W158_00_DEM';
const bytes = new Uint8Array(readFileSync(new URL(`./fixtures/${name}-overview.tif`, import.meta.url)));
const readRange = async (offset, length) => {
  // Only the smallest overview was recorded; a read past it means the reader asked for the wrong level.
  if (offset > 16384 && offset + length > bytes.length) throw new Error(`read past the recorded bytes at ${offset}`);
  return bytes.slice(offset, offset + length);
};

test('reads the georeference of a real Copernicus file', async () => {
  const cog = await openCog(readRange);
  assert.equal(cog.rasterType, 2, 'Copernicus files use pixel-is-point');
  // The tiepoint is the corner cell's center at 158° W, 22° N, so the outer edge is half a cell beyond.
  assert.ok(Math.abs(cog.west - (-158 - 0.5 / 1200)) < 1e-12);
  assert.ok(Math.abs(cog.north - (22 + 0.5 / 1200)) < 1e-12);
  assert.deepEqual(cog.levels.map(level => level.width), [1200, 600, 300]);
});

test('decodes real heights in the right places', async () => {
  const cog = await openCog(readRange);
  const level = cog.levels.at(-1);
  const tile = await readCogTile(cog, level, 0, 0, readRange);
  const at = (lat, lon) => tile[Math.floor((cog.north - lat) / level.resolutionY) * level.tileWidth + Math.floor((lon - cog.west) / level.resolutionX)];
  let highest = { value: -Infinity };
  for (let row = 0; row < level.height; row++) {
    for (let column = 0; column < level.width; column++) {
      const value = tile[row * level.tileWidth + column];
      if (value > highest.value) highest = { value, lat: cog.north - (row + 0.5) * level.resolutionY, lon: cog.west + (column + 0.5) * level.resolutionX };
    }
  }
  // The highest cell sits on the Koʻolau crest by Puʻu Kōnāhuanui (960 m), smoothed by 370 m cells.
  assert.ok(highest.value > 700 && highest.value < 1000, `highest ${highest.value}`);
  assert.ok(Math.abs(highest.lat - 21.354) < 0.01 && Math.abs(highest.lon - (-157.79)) < 0.01, `at ${highest.lat}, ${highest.lon}`);
  assert.equal(at(21.25, -157.84), 0, 'the sea off Waikīkī');
  assert.equal(at(21.3, -157.4), 0, 'the Kaiwi Channel');
  assert.ok(at(21.31, -157.8) > 100, 'Mānoa Valley');
  assert.ok(at(21.135, -157.21) > 100, 'west Molokaʻi');
});

test('the surface loader places real heights on the web map', async () => {
  const archiveRead = async (file, offset, length) => {
    if (file !== name) throw new MissingSurface(file);
    return readRange(offset, length);
  };
  const loadTile = createSurfaceTileLoader(archiveRead);
  // At zoom 7 a map pixel is about 1.1 km, so the 300-cell overview is the level to read.
  const zoom = 7;
  const { x, y } = worldPixel(21.35, -157.79, zoom);
  const tx = Math.floor(x / tileSize);
  const ty = Math.floor(y / tileSize);
  const values = await loadTile(zoom, tx, ty);
  const at = (lat, lon) => {
    const pixel = worldPixel(lat, lon, zoom);
    return values[Math.floor(pixel.y - ty * tileSize) * tileSize + Math.floor(pixel.x - tx * tileSize)];
  };
  assert.ok(at(21.354, -157.79) > 400, 'Koʻolau crest');
  assert.equal(at(21.2, -157.6), 0, 'open sea');
  assert.ok(worldLatLon(tx * tileSize, ty * tileSize, zoom).lon < -157.79);
});
