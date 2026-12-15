// Surface elevations (ground plus buildings and trees) from the Copernicus DEM, for line of sight.
// The data sits on AWS as one Cloud Optimized GeoTIFF per 1° square. Its bucket does not allow
// browser reads, so the app fetches byte ranges through its own server at /api/dem/.

import { openCog, readCogTile } from './cog.js';
import { metersPerPixel, tileSize, worldLatLon } from './terrain.js';

export const surfaceAttribution = 'Surface: <a href="https://registry.opendata.aws/copernicus-dem/">Copernicus DEM</a> © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA';
const metersPerDegree = 111320;
const demNamePattern = /^Copernicus_DSM_COG_(10|30)_[NS]\d{2}_00_[EW]\d{3}_00_DEM$/;

// The 1° square that holds a point is named after its south-west corner, e.g. N38_00_W091_00.
export function copernicusTileName(lat, lon, resolution = 30) {
  const south = Math.floor(lat);
  const west = Math.floor(lon);
  const latitude = `${south < 0 ? 'S' : 'N'}${String(Math.abs(south)).padStart(2, '0')}_00`;
  const longitude = `${west < 0 ? 'W' : 'E'}${String(Math.abs(west)).padStart(3, '0')}_00`;
  return `Copernicus_DSM_COG_${resolution === 90 ? 30 : 10}_${latitude}_${longitude}_DEM`;
}

export function validDemName(name) {
  return typeof name === 'string' && demNamePattern.test(name);
}

// GLO-30 names use "COG_10" (1 arc second) and GLO-90 names use "COG_30" (3 arc seconds).
export function demBucketUrl(name) {
  if (!validDemName(name)) throw new Error('Unknown Copernicus DEM tile.');
  const bucket = name.startsWith('Copernicus_DSM_COG_10_') ? 'copernicus-dem-30m' : 'copernicus-dem-90m';
  return `https://${bucket}.s3.amazonaws.com/${name}/${name}.tif`;
}

export function demProxyUrl(name) {
  if (!validDemName(name)) throw new Error('Unknown Copernicus DEM tile.');
  return `/api/dem/${name}.tif`;
}

// The coarsest overview that is still at least as fine as the map pixels, allowing a little slack.
export function chooseLevel(cog, targetMeters) {
  const fits = cog.levels.filter(level => level.resolutionY * metersPerDegree <= targetMeters * 1.5);
  return fits.length ? fits[fits.length - 1] : cog.levels[0];
}

export class MissingSurface extends Error {}

// Square longitudes run from -180 to 179; the square east of E179 is W180.
export function wrapSquare(lon) {
  return ((Math.floor(lon) + 180) % 360 + 360) % 360 - 180;
}

// Moves a longitude onto the same side of the antimeridian as a file's own coordinates.
function inFrame(lon, cog) {
  return lon + 360 * Math.round(((cog.west + cog.east) / 2 - lon) / 360);
}

// Reads byte ranges of a DEM tile through the app's server. Resolves null when the tile does not exist,
// which for Copernicus means open sea.
export function createProxyReader({ fetchImpl = (...args) => fetch(...args), timeout = 30000 } = {}) {
  return async (name, offset, length) => {
    const response = await fetchImpl(demProxyUrl(name), {
      headers: { Range: `bytes=${offset}-${offset + length - 1}` },
      signal: AbortSignal.timeout(timeout)
    });
    if (response.status === 404) throw new MissingSurface(name);
    if (response.status !== 206 && response.status !== 200) throw new Error(`Surface data returned HTTP ${response.status}.`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    // A server that ignores Range sends the whole file.
    if (response.status === 200) return bytes.subarray(offset, offset + length);
    return bytes;
  };
}

// Returns loadTile(zoom, x, y) for createTerrainSource: a Float32Array of 256 × 256 surface heights
// for one web map tile, sampled from whichever Copernicus squares and overviews cover it.
// readRange(name, offset, length) reads bytes from a DEM file and throws MissingSurface for a missing one.
export function createSurfaceTileLoader(readRange, { blockCacheSize = 12 } = {}) {
  const files = new Map();
  const blocks = new Map();

  // Opens the 30 m tile for a square, falling back to 90 m where 30 m is not public, and null for sea.
  function file(south, west) {
    const key = `${south}/${west}`;
    if (!files.has(key)) {
      const open = async resolution => {
        const name = copernicusTileName(south + 0.5, west + 0.5, resolution);
        try {
          const cog = await openCog((offset, length) => readRange(name, offset, length));
          return { name, cog };
        } catch (error) {
          if (error instanceof MissingSurface) return null;
          throw error;
        }
      };
      const entry = open(30).then(found => found ?? open(90));
      entry.catch(() => files.delete(key));
      files.set(key, entry);
    }
    return files.get(key);
  }

  function block(dem, level, column, row) {
    const key = `${dem.name}/${level.width}/${column}/${row}`;
    let entry = blocks.get(key);
    if (entry) {
      blocks.delete(key);
    } else {
      entry = readCogTile(dem.cog, level, column, row, (offset, length) => readRange(dem.name, offset, length));
      entry.catch(() => blocks.delete(key));
    }
    blocks.set(key, entry);
    while (blocks.size > blockCacheSize) blocks.delete(blocks.keys().next().value);
    return entry;
  }

  return async function loadTile(zoom, x, y) {
    const corner = worldLatLon(x * tileSize, y * tileSize, zoom);
    const far = worldLatLon((x + 1) * tileSize, (y + 1) * tileSize, zoom);
    const target = metersPerPixel((corner.lat + far.lat) / 2, zoom);
    const south = Math.floor(far.lat - 0.01);
    const north = Math.floor(corner.lat + 0.01);
    const west = Math.floor(corner.lon - 0.01);
    const east = Math.floor(far.lon + 0.01);

    // Load every square and internal block this tile can touch, including a pixel of margin for interpolation.
    const squares = new Map();
    const squareKey = (lat, lon) => (Math.floor(lat) + 90) * 400 + wrapSquare(lon) + 180;
    const opened = [];
    for (let lat = south; lat <= north; lat++) {
      for (let lon = west; lon <= east; lon++) {
        const wrapped = wrapSquare(lon);
        opened.push(file(lat, wrapped).then(dem => ({ lat, lon: wrapped, dem })));
      }
    }
    for (const { lat, lon, dem } of await Promise.all(opened)) {
      if (dem) squares.set(squareKey(lat, lon), { dem, level: chooseLevel(dem.cog, target), cells: new Map() });
    }
    const lats = [];
    const lons = [];
    for (let index = 0; index < tileSize; index++) {
      lats.push(worldLatLon(0, y * tileSize + index + 0.5, zoom).lat);
      lons.push(worldLatLon(x * tileSize + index + 0.5, 0, zoom).lon);
    }
    const needed = [];
    for (const square of squares.values()) {
      const { dem, level } = square;
      const { cog } = dem;
      const column = lon => Math.floor((inFrame(lon, cog) - cog.west) / level.resolutionX - 0.5);
      const row = lat => Math.floor((cog.north - lat) / level.resolutionY - 0.5);
      // A tile that crosses ±180° reaches this square from both sides; take the whole span it covers.
      const a = column(corner.lon);
      const b = column(far.lon);
      const c0 = Math.max(0, Math.min(a, b) - 1);
      const c1 = Math.min(level.width - 1, Math.max(a, b) + 2);
      const r0 = Math.max(0, row(corner.lat) - 1);
      const r1 = Math.min(level.height - 1, row(far.lat) + 2);
      if (c0 > c1 || r0 > r1) continue;
      for (let br = Math.floor(r0 / level.tileHeight); br <= Math.floor(r1 / level.tileHeight); br++) {
        for (let bc = Math.floor(c0 / level.tileWidth); bc <= Math.floor(c1 / level.tileWidth); bc++) {
          needed.push(block(dem, level, bc, br).then(values => square.cells.set(br * 4096 + bc, values)));
        }
      }
    }
    await Promise.all(needed);

    // The value of one DEM pixel, by its center, looked up in whichever square holds it; sea is 0.
    // Copernicus pixel centers fall exactly on square edges: a square's top row sits on its north edge and its
    // first column on its west edge. A quarter-pixel nudge south and east picks that square despite rounding.
    const valueAt = (lat, lon, resolutionX, resolutionY) => {
      const square = squares.get(squareKey(lat - resolutionY / 4, lon + resolutionX / 4));
      if (!square) return 0;
      const { dem: { cog }, level, cells } = square;
      const column = Math.min(level.width - 1, Math.max(0, Math.floor((inFrame(lon, cog) - cog.west) / level.resolutionX)));
      const row = Math.min(level.height - 1, Math.max(0, Math.floor((cog.north - lat) / level.resolutionY)));
      const values = cells.get(Math.floor(row / level.tileHeight) * 4096 + Math.floor(column / level.tileWidth));
      if (!values) return 0;
      const value = values[(row % level.tileHeight) * level.tileWidth + (column % level.tileWidth)];
      return Number.isFinite(value) && value !== cog.noData && value > -1000 ? value : 0;
    };

    const elevations = new Float32Array(tileSize * tileSize);
    // Over open sea there is no square to interpolate in, so borrow any loaded square's grid; sea reads as 0.
    const anySquare = squares.values().next().value;
    if (!anySquare) return elevations;
    for (let py = 0; py < tileSize; py++) {
      const lat = lats[py];
      for (let px = 0; px < tileSize; px++) {
        const lon = lons[px];
        const home = squares.get(squareKey(lat, lon)) ?? anySquare;
        // Bilinear interpolation between the four nearest pixel centers, which may sit in a neighboring square.
        const { cog } = home.dem;
        const { resolutionX, resolutionY } = home.level;
        const fx = (inFrame(lon, cog) - cog.west) / resolutionX - 0.5;
        const fy = (cog.north - lat) / resolutionY - 0.5;
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const tx = fx - x0;
        const ty = fy - y0;
        const lon0 = cog.west + (x0 + 0.5) * resolutionX;
        const lon1 = lon0 + resolutionX;
        const lat0 = cog.north - (y0 + 0.5) * resolutionY;
        const lat1 = lat0 - resolutionY;
        const top = valueAt(lat0, lon0, resolutionX, resolutionY) * (1 - tx) + valueAt(lat0, lon1, resolutionX, resolutionY) * tx;
        const bottom = valueAt(lat1, lon0, resolutionX, resolutionY) * (1 - tx) + valueAt(lat1, lon1, resolutionX, resolutionY) * tx;
        elevations[py * tileSize + px] = top * (1 - ty) + bottom * ty;
      }
    }
    return elevations;
  };
}
