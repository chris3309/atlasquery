// Terrain math for line-of-sight checks and viewsheds.
// Elevations come from the free AWS Terrain Tiles (Terrarium PNG encoding), which need no API key.

export const tileSize = 256;
export const earthRadius = 6371008.8;
export const refraction = 0.13;
export const maxTerrainZoom = 15;
export const minTerrainZoom = 8;
export const maxSightLatitude = 84;
export const maxViewshedRadius = 25000;
export const maxProfileDistance = 100000;
const maxViewshedRadiusPixels = 384;
const maxProfilePixels = 1200;
const radians = degrees => degrees * Math.PI / 180;

// Tile template for the same tiles, for map libraries that fill in {z}/{x}/{y} themselves.
export const terrainTileTemplate = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

export function terrainTileUrl(zoom, x, y) {
  return terrainTileTemplate.replace('{z}', zoom).replace('{x}', x).replace('{y}', y);
}

export function terrariumElevation(red, green, blue) {
  return red * 256 + green + blue / 256 - 32768;
}

// Decodes RGBA pixels into elevations in meters. Sea floor is raised to sea level by default,
// because a line of sight over water crosses the water surface, not the bathymetry below it.
export function decodeTerrarium(rgba, seaLevelFloor = true) {
  const elevations = new Float32Array(rgba.length / 4);
  for (let index = 0; index < elevations.length; index++) {
    const offset = index * 4;
    const elevation = terrariumElevation(rgba[offset], rgba[offset + 1], rgba[offset + 2]);
    elevations[index] = seaLevelFloor && elevation < 0 ? 0 : elevation;
  }
  return elevations;
}

export function worldPixel(lat, lon, zoom) {
  const scale = tileSize * 2 ** zoom;
  const sin = Math.sin(radians(lat));
  return {
    x: (lon + 180) / 360 * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale
  };
}

export function worldLatLon(x, y, zoom) {
  const scale = tileSize * 2 ** zoom;
  const n = Math.PI - 2 * Math.PI * y / scale;
  return { lat: Math.atan(Math.sinh(n)) * 180 / Math.PI, lon: x / scale * 360 - 180 };
}

export function metersPerPixel(lat, zoom) {
  return 2 * Math.PI * earthRadius * Math.cos(radians(lat)) / (tileSize * 2 ** zoom);
}

export function distanceBetween(from, to) {
  const dLat = radians(to.lat - from.lat);
  const dLon = radians(to.lon - from.lon);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(a)));
}

// How far the ground falls away below a level sight line, after standard atmospheric refraction.
export function curvatureDrop(distance, k = refraction) {
  return distance * distance * (1 - k) / (2 * earthRadius);
}

function clampZoom(zoom) {
  return Math.max(minTerrainZoom, Math.min(maxTerrainZoom, Math.floor(zoom)));
}

export function viewshedZoom(lat, radius) {
  return clampZoom(Math.log2(metersPerPixel(lat, 0) * maxViewshedRadiusPixels / radius));
}

export function profileZoom(lat, distance) {
  return clampZoom(Math.log2(metersPerPixel(lat, 0) * maxProfilePixels / Math.max(distance, 1)));
}

export function validSightPoint(point) {
  return Number.isFinite(point?.lat) && Number.isFinite(point?.lon) && Math.abs(point.lat) <= maxSightLatitude;
}

function requireSight(condition, message) {
  if (!condition) throw new Error(message);
}

function cleanHeight(value, label) {
  requireSight(Number.isFinite(value) && value >= 0 && value <= 1000, `${label} must be between 0 and 1,000 meters.`);
  return value;
}

// Bilinear elevation at a continuous grid position, where pixel i covers [i, i + 1).
export function sampleGrid(grid, x, y) {
  const { width, height, elevations } = grid;
  const fx = Math.min(width - 1, Math.max(0, x - 0.5));
  const fy = Math.min(height - 1, Math.max(0, y - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const top = elevations[y0 * width + x0] * (1 - tx) + elevations[y0 * width + x1] * tx;
  const bottom = elevations[y1 * width + x0] * (1 - tx) + elevations[y1 * width + x1] * tx;
  return top * (1 - ty) + bottom * ty;
}

// Visibility of every grid cell from an observer, by casting rays to each cell on the square
// that encloses the search radius (an R2-style sweep). Cell values: 0 outside, 1 hidden, 2 visible.
export function computeViewshed(grid, { observerX, observerY, radius, observerHeight, targetHeight, curvature = true }) {
  const { width, height, elevations } = grid;
  const meters = grid.metersPerPixel;
  requireSight(Number.isFinite(observerX) && Number.isFinite(observerY) && observerX >= 0 && observerY >= 0 &&
    observerX < width && observerY < height, 'The observer is outside the loaded terrain.');
  requireSight(Number.isFinite(radius) && radius > 0 && radius <= maxViewshedRadius, 'Choose a radius up to 25 km.');
  cleanHeight(observerHeight, 'Eye height');
  cleanHeight(targetHeight, 'Target height');
  const cells = new Uint8Array(width * height);
  const ground = sampleGrid(grid, observerX, observerY);
  const eye = ground + observerHeight;
  const reach = Math.ceil(radius / meters);
  const cx = Math.floor(observerX);
  const cy = Math.floor(observerY);
  const crop = {
    x0: Math.max(0, cx - reach), y0: Math.max(0, cy - reach),
    x1: Math.min(width, cx + reach + 1), y1: Math.min(height, cy + reach + 1)
  };
  for (let y = crop.y0; y < crop.y1; y++) {
    for (let x = crop.x0; x < crop.x1; x++) {
      if (Math.hypot(x + 0.5 - observerX, y + 0.5 - observerY) * meters <= radius) cells[y * width + x] = 1;
    }
  }
  cells[cy * width + cx] = 2;

  const cast = (endX, endY) => {
    const dx = endX + 0.5 - observerX;
    const dy = endY + 0.5 - observerY;
    const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)));
    let horizon = -Infinity;
    for (let step = 1; step <= steps; step++) {
      const x = Math.floor(observerX + dx * step / steps);
      const y = Math.floor(observerY + dy * step / steps);
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const distance = Math.hypot(x + 0.5 - observerX, y + 0.5 - observerY) * meters;
      if (distance > radius) return;
      if (distance < 1e-6) continue;
      const index = y * width + x;
      const surface = elevations[index] - (curvature ? curvatureDrop(distance) : 0) - eye;
      if ((surface + targetHeight) / distance >= horizon) cells[index] = 2;
      horizon = Math.max(horizon, surface / distance);
    }
  };
  for (let offset = -reach; offset <= reach; offset++) {
    cast(cx + offset, cy - reach);
    cast(cx + offset, cy + reach);
    cast(cx - reach, cy + offset);
    cast(cx + reach, cy + offset);
  }

  let visible = 0;
  let total = 0;
  for (let y = crop.y0; y < crop.y1; y++) {
    for (let x = crop.x0; x < crop.x1; x++) {
      const value = cells[y * width + x];
      if (value) total++;
      if (value === 2) visible++;
    }
  }
  const cellArea = meters * meters;
  return {
    cells, crop, ground, eye, radius, observerHeight, targetHeight,
    visibleArea: visible * cellArea, totalArea: total * cellArea, visibleShare: total ? visible / total : 0
  };
}

export const viewshedColors = Object.freeze({ visible: Object.freeze([92, 228, 200, 118]), hidden: Object.freeze([6, 10, 14, 128]) });

// RGBA pixels for the cropped viewshed, ready for an ImageData. colors.visible and colors.hidden are
// [r, g, b, a] for ground in view and out of view (the theme's, from sight.js); Classic's by default.
export function viewshedPixels(viewshed, width, { visible: visibleColor = viewshedColors.visible, hidden: hiddenColor = viewshedColors.hidden } = {}) {
  const { cells, crop } = viewshed;
  const cropWidth = crop.x1 - crop.x0;
  const pixels = new Uint8ClampedArray(cropWidth * (crop.y1 - crop.y0) * 4);
  for (let y = crop.y0; y < crop.y1; y++) {
    for (let x = crop.x0; x < crop.x1; x++) {
      const value = cells[y * width + x];
      if (!value) continue;
      pixels.set(value === 2 ? visibleColor : hiddenColor, ((y - crop.y0) * cropWidth + x - crop.x0) * 4);
    }
  }
  return pixels;
}

export function viewshedBounds(grid, viewshed) {
  const { x0, y0, x1, y1 } = viewshed.crop;
  const northWest = worldLatLon(grid.originX + x0, grid.originY + y0, grid.zoom);
  const southEast = worldLatLon(grid.originX + x1, grid.originY + y1, grid.zoom);
  return [[southEast.lat, northWest.lon], [northWest.lat, southEast.lon]];
}

// true when the point is in view, false when terrain hides it, and null outside the viewshed.
export function viewshedVisibility(grid, viewshed, point) {
  if (!grid || !viewshed || !validSightPoint(point)) return null;
  const scale = tileSize * 2 ** grid.zoom;
  const world = worldPixel(point.lat, point.lon, grid.zoom);
  // Bring the point onto the same copy of the world as the grid.
  const shift = Math.round((grid.originX + grid.width / 2 - world.x) / scale) * scale;
  const x = Math.floor(world.x + shift - grid.originX);
  const y = Math.floor(world.y - grid.originY);
  if (x < 0 || y < 0 || x >= grid.width || y >= grid.height) return null;
  const value = viewshed.cells[y * grid.width + x];
  return value === 0 ? null : value === 2;
}

// Checks a terrain profile from observer (first sample) to target (last sample).
export function lineOfSight(profile, { observerHeight, targetHeight, curvature = true }) {
  requireSight(Array.isArray(profile) && profile.length >= 2, 'A line of sight needs at least two terrain samples.');
  cleanHeight(observerHeight, 'Eye height');
  cleanHeight(targetHeight, 'Target height');
  const drop = distance => curvature ? curvatureDrop(distance) : 0;
  const last = profile[profile.length - 1];
  const total = last.distance;
  requireSight(Number.isFinite(total) && total > 0, 'Place the target away from the observer.');
  const eye = profile[0].elevation + observerHeight;
  const top = last.elevation - drop(total) + targetHeight;
  const points = profile.map(({ distance, elevation }) => ({ distance, ground: elevation - drop(distance) }));
  let horizon = -Infinity;
  let blocker = null;
  let firstBlock = null;
  let lowest = Infinity;
  for (let index = 1; index < points.length - 1; index++) {
    const { distance, ground } = points[index];
    if (distance <= 0 || distance >= total) continue;
    const clearance = eye + (top - eye) * distance / total - ground;
    if (clearance < lowest) lowest = clearance;
    if (clearance < 0 && firstBlock == null) firstBlock = index;
    const slope = (ground - eye) / distance;
    if (slope > horizon) {
      horizon = slope;
      blocker = index;
    }
  }
  const visible = firstBlock == null;
  // The height a target needs at this spot before any part of it shows above the terrain.
  const neededHeight = Number.isFinite(horizon) ? Math.max(0, eye + horizon * total - (last.elevation - drop(total))) : 0;
  return {
    visible, eye, top, total, points,
    clearance: Number.isFinite(lowest) ? lowest : null,
    firstBlock, blocker: visible ? null : blocker,
    neededHeight
  };
}

function terrariumTile(rgba, seaLevelFloor) {
  if (!rgba || rgba.length !== tileSize * tileSize * 4) throw new Error('A terrain tile had an unexpected size.');
  return decodeTerrarium(rgba, seaLevelFloor);
}

function elevationTile(values) {
  if (!(values instanceof Float32Array) || values.length !== tileSize * tileSize) throw new Error('A surface tile had an unexpected size.');
  return values;
}

// Loads and caches terrain tiles. loadTile(zoom, x, y) resolves to RGBA pixels of one 256 × 256 Terrarium tile,
// or, with { elevations: true }, straight to a Float32Array of 256 × 256 heights in meters.
export function createTerrainSource(loadTile, { cacheSize = 96, seaLevelFloor = true, elevations: direct = false } = {}) {
  const cache = new Map();

  function tile(zoom, x, y) {
    const count = 2 ** zoom;
    if (y < 0 || y >= count) return Promise.resolve(null);
    const wrapped = ((x % count) + count) % count;
    const key = `${zoom}/${wrapped}/${y}`;
    let entry = cache.get(key);
    if (entry) {
      cache.delete(key);
    } else {
      entry = Promise.resolve().then(() => loadTile(zoom, wrapped, y))
        .then(data => direct ? elevationTile(data) : terrariumTile(data, seaLevelFloor));
      entry.catch(() => cache.delete(key));
    }
    cache.set(key, entry);
    while (cache.size > cacheSize) cache.delete(cache.keys().next().value);
    return entry;
  }

  async function grid(center, radius) {
    requireSight(validSightPoint(center), `Line of sight works between ${maxSightLatitude}° north and south.`);
    requireSight(Number.isFinite(radius) && radius > 0 && radius <= maxViewshedRadius, 'Choose a radius up to 25 km.');
    const zoom = viewshedZoom(center.lat, radius);
    const meters = metersPerPixel(center.lat, zoom);
    const world = worldPixel(center.lat, center.lon, zoom);
    const reach = Math.ceil(radius / meters) + 2;
    const tx0 = Math.floor((world.x - reach) / tileSize);
    const ty0 = Math.floor((world.y - reach) / tileSize);
    const tx1 = Math.floor((world.x + reach) / tileSize);
    const ty1 = Math.floor((world.y + reach) / tileSize);
    const columns = tx1 - tx0 + 1;
    const rows = ty1 - ty0 + 1;
    const width = columns * tileSize;
    const elevations = new Float32Array(width * rows * tileSize);
    const jobs = [];
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        jobs.push(tile(zoom, tx, ty).then(values => {
          if (!values) return;
          const left = (tx - tx0) * tileSize;
          const top = (ty - ty0) * tileSize;
          for (let row = 0; row < tileSize; row++) {
            elevations.set(values.subarray(row * tileSize, (row + 1) * tileSize), (top + row) * width + left);
          }
        }));
      }
    }
    await Promise.all(jobs);
    const originX = tx0 * tileSize;
    const originY = ty0 * tileSize;
    return {
      zoom, width, height: rows * tileSize, elevations, metersPerPixel: meters, originX, originY,
      observerX: world.x - originX, observerY: world.y - originY, tiles: jobs.length
    };
  }

  async function profile(from, to) {
    requireSight(validSightPoint(from) && validSightPoint(to), `Line of sight works between ${maxSightLatitude}° north and south.`);
    const total = distanceBetween(from, to);
    requireSight(total >= 1, 'Place the target away from the observer.');
    requireSight(total <= maxProfileDistance, 'Place the target within 100 km of the observer.');
    const zoom = profileZoom(Math.max(Math.abs(from.lat), Math.abs(to.lat)), total);
    const start = worldPixel(from.lat, from.lon, zoom);
    const scale = tileSize * 2 ** zoom;
    const end = worldPixel(to.lat, to.lon, zoom);
    // Take the short way around the antimeridian.
    end.x += Math.round((start.x - end.x) / scale) * scale;
    const samples = Math.min(1500, Math.max(2, Math.ceil(Math.hypot(end.x - start.x, end.y - start.y)) + 1));
    const positions = Array.from({ length: samples }, (_, index) => {
      const t = index / (samples - 1);
      return { t, x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t };
    });
    const needed = new Map();
    for (const { x, y } of positions) {
      for (const px of [Math.floor(x - 0.5), Math.floor(x + 0.5)]) {
        for (const py of [Math.floor(y - 0.5), Math.floor(y + 0.5)]) {
          const tx = Math.floor(px / tileSize);
          const ty = Math.floor(py / tileSize);
          needed.set(`${tx}/${ty}`, [tx, ty]);
        }
      }
    }
    const tiles = new Map();
    await Promise.all([...needed].map(async ([key, [tx, ty]]) => tiles.set(key, await tile(zoom, tx, ty))));
    const pixel = (px, py) => {
      const values = tiles.get(`${Math.floor(px / tileSize)}/${Math.floor(py / tileSize)}`);
      if (!values) return 0;
      const lx = ((px % tileSize) + tileSize) % tileSize;
      const ly = ((py % tileSize) + tileSize) % tileSize;
      return values[ly * tileSize + lx];
    };
    const sample = (x, y) => {
      const fx = x - 0.5;
      const fy = y - 0.5;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const top = pixel(x0, y0) * (1 - tx) + pixel(x0 + 1, y0) * tx;
      const bottom = pixel(x0, y0 + 1) * (1 - tx) + pixel(x0 + 1, y0 + 1) * tx;
      return top * (1 - ty) + bottom * ty;
    };
    return {
      zoom, distance: total,
      samples: positions.map(({ t, x, y }) => ({ distance: t * total, elevation: sample(x, y) }))
    };
  }

  return { grid, profile, tile };
}
