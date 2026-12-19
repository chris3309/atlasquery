// Skyline panorama: the horizon that the terrain makes all around a viewpoint, for comparing the mountain
// skyline in a photo with what a candidate spot would really see. Pure functions, no DOM.
//
// Rays leave the viewpoint every quarter degree of azimuth along great circles. Each samples the ground at
// steps that grow with distance, from terrain tiles whose zoom also falls with distance, so a far ridge is
// read as coarsely as it is seen. Earth curvature and standard refraction lower every sample (curvatureDrop),
// and the highest elevation angle along a ray is the skyline in that direction.

import { angleDifference, compassPoint } from './sun.js';
import {
  curvatureDrop, distanceBetween, earthRadius, maxSightLatitude, maxTerrainZoom, metersPerPixel, minTerrainZoom,
  tileSize
} from './terrain.js';

export const skylineLimits = Object.freeze({
  minDistance: 5000,
  maxDistance: 100000,
  defaultDistance: 40000,
  // Surface heights (buildings and trees) come from many small byte-range reads, and trees stop mattering
  // long before 100 km, so that model stops sooner.
  surfaceMaxDistance: 30000,
  maxEye: 1000,
  maxTiles: 180,
  nearZoom: 13
});
export const distanceChoices = [10, 20, 40, 60, 100];
export const fieldOfViewChoices = [30, 60, 90, 180, 360];
export const exaggerationChoices = [1, 2, 3];
export const defaultAzimuthStep = 0.25;
// The ground is read with pixels about 1/400 of their distance across (0.15° to 0.3° as seen from the
// viewpoint), and rays step about as far. Doubling `detail` halves the tiles that a far ring needs.
export const pixelFactor = 1 / 400;
const detailSteps = [1, 1.5, 2, 3, 4];
const rad = Math.PI / 180;
const deg = 180 / Math.PI;

export function normalizeAzimuth(azimuth) {
  return ((azimuth % 360) + 360) % 360;
}

// Shortest signed turn from b to a, in (-180, 180]: 1° minus 359° is 2°.
export const azimuthDelta = angleDifference;

// Initial great-circle bearing from one point to another, in degrees clockwise from true north.
export function bearingBetween(from, to) {
  const φ1 = from.lat * rad;
  const φ2 = to.lat * rad;
  const Δλ = (to.lon - from.lon) * rad;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return normalizeAzimuth(Math.atan2(y, x) * deg);
}

// Elevation angle in degrees of a point `height` meters above sea level, `distance` meters away along the
// ground, seen from an eye at `eye` meters, with curvature and refraction.
export function elevationAngle(height, distance, eye) {
  return Math.atan2(height - curvatureDrop(distance) - eye, distance) * deg;
}

// The terrain zoom that a ray reads at a distance: the coarsest whose pixels are no wider than about
// distance × pixelFactor × detail, between the app's lowest terrain zoom and `nearZoom`.
export function skylineZoom(lat, distance, { detail = 1, nearZoom = skylineLimits.nearZoom } = {}) {
  const target = Math.max(1, distance) * pixelFactor * detail;
  const zoom = Math.floor(Math.log2(metersPerPixel(lat, 0) / target));
  return Math.max(minTerrainZoom, Math.min(nearZoom, maxTerrainZoom, zoom));
}

// Distance rings, nearest first, each read at one zoom: [{ zoom, inner, outer }].
export function skylineBands(lat, maxDistance, { detail = 1, nearZoom = skylineLimits.nearZoom } = {}) {
  const bands = [];
  let inner = 0;
  let zoom = skylineZoom(lat, 0, { detail, nearZoom });
  while (inner < maxDistance) {
    // skylineZoom stays at `zoom` out to metersPerPixel(zoom) / (pixelFactor × detail).
    const outer = zoom <= minTerrainZoom ? maxDistance : Math.min(maxDistance, metersPerPixel(lat, zoom) / (pixelFactor * detail));
    if (outer > inner) bands.push({ zoom, inner, outer });
    inner = outer;
    zoom -= 1;
  }
  return bands;
}

// Web Mercator world pixel of a point, from the sine of its latitude, at a zoom.
function worldX(lon, scale) {
  return (lon + 180) / 360 * scale;
}

function worldY(sinLat, scale) {
  return (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
}

// The tiles each ring needs: those whose square meets the ring around the viewpoint. Web Mercator stretches
// with latitude, so the ring is widened a little to be safe.
export function bandTiles(observer, band) {
  const scale = tileSize * 2 ** band.zoom;
  const sinLat = Math.sin(observer.lat * rad);
  const cx = worldX(observer.lon, scale);
  const cy = worldY(sinLat, scale);
  // Pixels per meter grows toward the poles; take the largest over the ring's latitudes.
  const reachLat = Math.min(89, Math.abs(observer.lat) + band.outer / 111320 * 1.05);
  const outerPixels = band.outer / metersPerPixel(reachLat, band.zoom) + 3;
  const innerPixels = Math.max(0, band.inner / metersPerPixel(Math.abs(observer.lat), band.zoom) * 0.96 - 3);
  const count = 2 ** band.zoom;
  const tiles = [];
  const ty0 = Math.max(0, Math.floor((cy - outerPixels) / tileSize));
  const ty1 = Math.min(count - 1, Math.floor((cy + outerPixels) / tileSize));
  const tx0 = Math.floor((cx - outerPixels) / tileSize);
  const tx1 = Math.floor((cx + outerPixels) / tileSize);
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const left = tx * tileSize;
      const top = ty * tileSize;
      const nearX = Math.max(left, Math.min(cx, left + tileSize));
      const nearY = Math.max(top, Math.min(cy, top + tileSize));
      const near = Math.hypot(nearX - cx, nearY - cy);
      const far = Math.hypot(Math.max(Math.abs(cx - left), Math.abs(cx - left - tileSize)), Math.max(Math.abs(cy - top), Math.abs(cy - top - tileSize)));
      if (near <= outerPixels && far >= innerPixels) tiles.push({ zoom: band.zoom, x: ((tx % count) + count) % count, y: ty });
    }
  }
  return tiles;
}

// Picks how finely to read the ground so one panorama loads at most `maxTiles` tiles, coarsening the far
// rings first by raising `detail`. Returns { bands, tiles, detail, nearZoom }.
export function planSkyline(observer, maxDistance, { maxTiles = skylineLimits.maxTiles, nearZoom = skylineLimits.nearZoom } = {}) {
  requirePoint(observer);
  for (const zoomCap of [nearZoom, nearZoom - 1, nearZoom - 2]) {
    for (const detail of detailSteps) {
      const bands = skylineBands(observer.lat, maxDistance, { detail, nearZoom: zoomCap });
      const seen = new Map();
      for (const band of bands) {
        band.tiles = bandTiles(observer, band);
        for (const tile of band.tiles) seen.set(`${tile.zoom}/${tile.x}/${tile.y}`, tile);
      }
      if (seen.size <= maxTiles) return { bands, tiles: [...seen.values()], detail, nearZoom: zoomCap };
    }
  }
  throw new Error('This panorama would need too many terrain tiles. Choose a shorter distance.');
}

function requirePoint(point) {
  if (!Number.isFinite(point?.lat) || !Number.isFinite(point?.lon) || Math.abs(point.lat) > maxSightLatitude) {
    throw new Error(`Skyline panoramas work between ${maxSightLatitude}° north and south.`);
  }
}

// An elevation reader over loaded tiles: sample(lat, lon, distance) reads bilinearly at the zoom of the ring
// that holds `distance`, and gives NaN where a tile is missing. tiles maps "zoom/x/y" to 256 × 256 heights.
export function createTileSampler(bands, tiles) {
  const rings = bands.map(band => {
    const count = 2 ** band.zoom;
    const store = new Map();
    for (const [key, values] of tiles) {
      const [zoom, x, y] = key.split('/').map(Number);
      if (zoom === band.zoom && values) store.set(y * count + x, values);
    }
    return { ...band, count, scale: tileSize * count, store, lastKey: -1, lastValues: null };
  });
  const pixel = (ring, px, py) => {
    const tx = Math.floor(px / tileSize);
    const ty = Math.floor(py / tileSize);
    if (ty < 0 || ty >= ring.count) return NaN;
    const key = ty * ring.count + (((tx % ring.count) + ring.count) % ring.count);
    if (key !== ring.lastKey) {
      ring.lastKey = key;
      ring.lastValues = ring.store.get(key) ?? null;
    }
    if (!ring.lastValues) return NaN;
    return ring.lastValues[(py - ty * tileSize) * tileSize + (px - tx * tileSize)];
  };
  let current = 0;
  function sampleWorld(ring, x, y) {
    const fx = x - 0.5;
    const fy = y - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const top = pixel(ring, x0, y0) * (1 - tx) + pixel(ring, x0 + 1, y0) * tx;
    const bottom = pixel(ring, x0, y0 + 1) * (1 - tx) + pixel(ring, x0 + 1, y0 + 1) * tx;
    return top * (1 - ty) + bottom * ty;
  }
  function ringFor(distance) {
    while (current > 0 && distance < rings[current].inner) current--;
    while (current < rings.length - 1 && distance >= rings[current].outer) current++;
    return rings[current];
  }
  const sample = (lat, lon, distance = 0) => {
    if (!rings.length) return NaN;
    const ring = ringFor(distance);
    const s = Math.sin(lat * rad);
    return sampleWorld(ring, worldX(lon, ring.scale), worldY(s, ring.scale));
  };
  // The same with the sine of the latitude already known, for the ray loop.
  sample.fromSine = (sinLat, lon, distance) => {
    const ring = ringFor(distance);
    return sampleWorld(ring, worldX(lon, ring.scale), worldY(sinLat, ring.scale));
  };
  sample.nearMeters = lat => rings.length ? metersPerPixel(lat, rings[0].zoom) : 30;
  return sample;
}

// Ray stepping: steps start at about one near pixel and grow in proportion to distance.
export function stepPlan(lat, sample, detail = 1) {
  const minStep = Math.max(5, sample.nearMeters?.(lat) ?? 30);
  return { minStep, start: 2 * minStep, factor: pixelFactor * detail };
}

// Walks one ray from `from` to `to` meters along `azimuth` and returns the highest elevation angle on it:
// { angle (degrees), slope, distance, lat, lon, elevation, layers }. layers[j] is the highest angle within
// `thresholds[j]` meters, which shades near and far ridges apart. Missing data is skipped.
export function castRay(sample, observer, azimuth, { eye, to, from, minStep, factor, thresholds = [] }) {
  const φ1 = observer.lat * rad;
  const sinφ1 = Math.sin(φ1);
  const cosφ1 = Math.cos(φ1);
  const θ = azimuth * rad;
  const sinθ = Math.sin(θ);
  const cosθ = Math.cos(θ);
  const layers = new Float64Array(thresholds.length).fill(NaN);
  let best = -Infinity;
  let bestDistance = NaN;
  let bestSin = NaN;
  let bestLon = NaN;
  let bestElevation = NaN;
  let layer = 0;
  let missing = 0;
  let samples = 0;
  const point = (distance, write) => {
    const δ = distance / earthRadius;
    const sinδ = Math.sin(δ);
    const cosδ = Math.cos(δ);
    const sinφ2 = sinφ1 * cosδ + cosφ1 * sinδ * cosθ;
    const λ2 = observer.lon + Math.atan2(sinθ * sinδ * cosφ1, cosδ - sinφ1 * sinφ2) * deg;
    write(sinφ2, λ2);
  };
  let sinNow = 0;
  let lonNow = 0;
  const keep = (s, l) => { sinNow = s; lonNow = l; };
  for (let distance = from; distance <= to; distance += Math.max(minStep, distance * factor)) {
    while (layer < thresholds.length && distance > thresholds[layer]) layers[layer++] = best;
    point(distance, keep);
    const elevation = sample.fromSine ? sample.fromSine(sinNow, lonNow, distance) : sample(Math.asin(sinNow) * deg, lonNow, distance);
    samples++;
    if (!Number.isFinite(elevation)) {
      missing++;
      continue;
    }
    const slope = (elevation - curvatureDrop(distance) - eye) / distance;
    if (slope > best) {
      best = slope;
      bestDistance = distance;
      bestSin = sinNow;
      bestLon = lonNow;
      bestElevation = elevation;
    }
  }
  while (layer < thresholds.length) layers[layer++] = best;
  const toAngle = slope => Number.isFinite(slope) ? Math.atan(slope) * deg : NaN;
  return {
    angle: toAngle(best), slope: best, distance: bestDistance,
    lat: Number.isFinite(bestSin) ? Math.asin(bestSin) * deg : NaN,
    lon: Number.isFinite(bestLon) ? ((bestLon + 540) % 360) - 180 : NaN,
    elevation: bestElevation, layers: Array.from(layers, toAngle), missing, samples
  };
}

// Ring distances for near-to-far shading, inside the panorama's reach.
export function layerDistances(maxDistance) {
  return [2000, 5000, 10000, 20000, 40000, 70000].filter(distance => distance < maxDistance * 0.9);
}

// The whole panorama. sample(lat, lon, distance) gives ground height in meters (NaN where unknown).
// Returns typed arrays indexed by ray, ray i pointing at azimuth i × step.
export function computeSkyline(sample, { observer, eyeHeight = 1.7, maxDistance = skylineLimits.defaultDistance, step = defaultAzimuthStep, detail = 1 } = {}) {
  requirePoint(observer);
  if (!(eyeHeight >= 0 && eyeHeight <= skylineLimits.maxEye)) throw new Error('Eye height must be between 0 and 1,000 meters.');
  if (!(maxDistance >= 100 && maxDistance <= skylineLimits.maxDistance)) throw new Error('Choose a distance up to 100 km.');
  if (!(step > 0 && step <= 5 && Number.isInteger(360 / step))) throw new Error('The azimuth step must divide 360°.');
  const ground = sample(observer.lat, observer.lon, 0);
  if (!Number.isFinite(ground)) throw new Error('There is no terrain data at the viewpoint.');
  const eye = ground + eyeHeight;
  const count = Math.round(360 / step);
  const { minStep, start, factor } = stepPlan(observer.lat, sample, detail);
  const thresholds = layerDistances(maxDistance);
  const angles = new Float32Array(count);
  const distances = new Float32Array(count);
  const elevations = new Float32Array(count);
  const ridge = new Float64Array(count * 2);
  const layers = thresholds.map(distance => ({ distance, angles: new Float32Array(count) }));
  let missing = 0;
  let samples = 0;
  for (let index = 0; index < count; index++) {
    const ray = castRay(sample, observer, index * step, { eye, from: start, to: maxDistance, minStep, factor, thresholds });
    angles[index] = ray.angle;
    distances[index] = ray.distance;
    elevations[index] = ray.elevation;
    ridge[index * 2] = ray.lat;
    ridge[index * 2 + 1] = ray.lon;
    ray.layers.forEach((angle, j) => { layers[j].angles[index] = angle; });
    missing += ray.missing;
    samples += ray.samples;
  }
  return {
    observer: { lat: observer.lat, lon: observer.lon }, ground, eye, eyeHeight, maxDistance, step, count,
    angles, distances, elevations, ridge, layers, minStep, start, factor,
    missingShare: samples ? missing / samples : 0
  };
}

// The skyline angle at any azimuth, interpolated between the two nearest rays (wrapping past north).
export function skylineAt(skyline, azimuth) {
  const position = normalizeAzimuth(azimuth) / skyline.step;
  const i0 = Math.floor(position) % skyline.count;
  const i1 = (i0 + 1) % skyline.count;
  const t = position - Math.floor(position);
  const a = skyline.angles[i0];
  const b = skyline.angles[i1];
  if (!Number.isFinite(a)) return b;
  if (!Number.isFinite(b)) return a;
  return a * (1 - t) + b * t;
}

// The ray nearest an azimuth, with where its ridge is.
export function ridgeAt(skyline, azimuth) {
  const index = Math.round(normalizeAzimuth(azimuth) / skyline.step) % skyline.count;
  return {
    index,
    azimuth: index * skyline.step,
    angle: skyline.angles[index],
    distance: skyline.distances[index],
    elevation: skyline.elevations[index],
    lat: skyline.ridge[index * 2],
    lon: skyline.ridge[index * 2 + 1]
  };
}

// The skyline's ridge points as map lines, broken where the ridge jumps from one range to another.
export function horizonLines(skyline, { jump = 0.25 } = {}) {
  const lines = [];
  let line = [];
  let previous = null;
  for (let index = 0; index <= skyline.count; index++) {
    const i = index % skyline.count;
    const distance = skyline.distances[i];
    const lat = skyline.ridge[i * 2];
    const lon = skyline.ridge[i * 2 + 1];
    const ok = Number.isFinite(distance) && Number.isFinite(lat);
    const joined = ok && previous != null && Math.abs(distance - previous) <= jump * Math.max(distance, previous);
    if (!joined && line.length > 1) lines.push(line);
    if (!joined) line = [];
    if (ok) line.push([lat, lon]);
    previous = ok ? distance : null;
  }
  if (line.length > 1) lines.push(line);
  return lines;
}

// "1234", "1234.5 m", "4478m" and "5280 ft" in meters; anything else is null.
export function parseElevation(text) {
  const match = /^\s*(-?\d{1,5}(?:\.\d+)?)\s*(m|meters?|metres?|ft|feet|')?\s*$/i.exec(String(text ?? '').replace(/,(?=\d{3}\b)/g, ''));
  if (!match) return null;
  const value = Number(match[1]);
  const feet = /^(ft|feet|')$/i.test(match[2] ?? '');
  const meters = feet ? value * 0.3048 : value;
  return meters > -500 && meters < 9000 ? meters : null;
}

// The Overpass query for named peaks and volcanoes (and, optionally, towers and masts with a height)
// within `distance` meters: one or two bounding boxes (two where the box crosses the antimeridian), cut to
// the circle with around, so the answer's cap is not spent on corners the panorama never reaches.
export const peakLimit = 4000;

export function peakQuery(observer, distance, { structures = false, limit = peakLimit } = {}) {
  const dLat = distance / 111320;
  const dLon = distance / (111320 * Math.max(0.05, Math.cos(observer.lat * rad)));
  const south = Math.max(-90, observer.lat - dLat).toFixed(5);
  const north = Math.min(90, observer.lat + dLat).toFixed(5);
  const west = observer.lon - dLon;
  const east = observer.lon + dLon;
  const boxes = west < -180 ? [[west + 360, 180], [-180, east]] : east > 180 ? [[west, 180], [-180, east - 360]] : [[west, east]];
  const around = `(around:${Math.round(distance)},${observer.lat.toFixed(5)},${observer.lon.toFixed(5)})`;
  const lines = [];
  for (const [w, e] of boxes) {
    const box = `${south},${w.toFixed(5)},${north},${e.toFixed(5)}`;
    lines.push(`  node["natural"~"^(peak|volcano)$"]["name"](${box})${around};`);
    if (structures) lines.push(`  node["man_made"~"^(tower|mast)$"]["height"](${box})${around};`);
  }
  return `[out:json][timeout:60];\n(\n${lines.join('\n')}\n);\nout body qt ${limit};`;
}

// Peaks from an Overpass answer: [{ id, name, kind, lat, lon, ele, height }]. ele is the tagged summit
// height (null when missing or unreadable); height is a tower's or mast's own height above the ground.
export function peaksFromOverpass(payload) {
  const peaks = [];
  const seen = new Set();
  for (const element of payload?.elements ?? []) {
    if (element?.type !== 'node' || !Number.isFinite(element.lat) || !Number.isFinite(element.lon)) continue;
    const key = `node/${element.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const tags = element.tags ?? {};
    const natural = tags.natural === 'peak' || tags.natural === 'volcano' ? tags.natural : null;
    const structure = !natural && (tags.man_made === 'tower' || tags.man_made === 'mast') ? tags.man_made : null;
    if (!natural && !structure) continue;
    const height = structure ? parseElevation(tags.height) : null;
    if (structure && !(height > 0)) continue;
    const name = String(tags.name ?? '').trim() || (structure ? (structure === 'mast' ? 'Mast' : 'Tower') : '');
    if (!name) continue;
    peaks.push({ id: key, name, kind: natural ?? structure, lat: element.lat, lon: element.lon, ele: natural ? parseElevation(tags.ele) : null, height });
  }
  return peaks;
}

// How far below the computed skyline a peak may sit and still count as on it: terrain tiles smooth summits,
// tagged heights differ from the model by tens of meters, and a peak can fall between two rays.
export function peakTolerance(distance) {
  return 0.12 + Math.atan(20 / Math.max(distance, 1)) * deg;
}

// The peaks that are on the skyline: their summit is no more than peakTolerance below the horizon at their
// azimuth, and, given `sample`, no ridge in front of them rises above it. Returns
// [{ peak, azimuth, angle, distance, elevation, horizon }] sorted by azimuth.
export function visiblePeaks(skyline, peaks, { sample = null, minDistance = 250 } = {}) {
  const { observer, eye, maxDistance } = skyline;
  const found = [];
  for (const peak of peaks ?? []) {
    const distance = distanceBetween(observer, peak);
    if (!(distance >= minDistance && distance <= maxDistance)) continue;
    const azimuth = bearingBetween(observer, peak);
    let top = peak.ele;
    if (peak.height != null || !Number.isFinite(top)) {
      const ground = sample ? sample(peak.lat, peak.lon, distance) : NaN;
      if (!Number.isFinite(ground)) {
        if (!Number.isFinite(top)) continue;
      } else {
        top = peak.height != null ? ground + peak.height : ground;
      }
    }
    const angle = elevationAngle(top, distance, eye);
    const horizon = skylineAt(skyline, azimuth);
    const tolerance = peakTolerance(distance);
    if (Number.isFinite(horizon) && angle < horizon - tolerance) continue;
    if (sample) {
      // A ridge in front of the peak, along its own azimuth (which may fall between two rays).
      const { minStep, factor, start } = skyline;
      const reach = distance - Math.max(3 * minStep, distance * 0.03);
      if (reach > start) {
        const front = castRay(sample, observer, azimuth, { eye, from: start, to: reach, minStep, factor });
        if (Number.isFinite(front.angle) && front.angle > angle + tolerance) continue;
      }
    }
    found.push({ peak, azimuth, angle, distance, elevation: top, horizon });
  }
  return found.sort((a, b) => a.azimuth - b.azimuth);
}

// Which peak names to show: the most important first, each in the lowest of `rows` label rows where it does
// not overlap a label already placed. items: [{ x, width, priority }] in pixels. Returns the placed items
// with a row, in the order given; those that do not fit are left out.
export function layoutLabels(items, { rows = 3, gap = 6 } = {}) {
  const placed = Array.from({ length: rows }, () => []);
  const kept = new Map();
  const order = [...items.keys()].sort((a, b) => (items[b].priority ?? 0) - (items[a].priority ?? 0) || items[a].x - items[b].x);
  for (const index of order) {
    const item = items[index];
    const left = item.x - item.width / 2;
    const right = item.x + item.width / 2;
    for (let row = 0; row < rows; row++) {
      if (placed[row].some(([l, r]) => left < r + gap && right > l - gap)) continue;
      placed[row].push([left, right]);
      kept.set(index, row);
      break;
    }
  }
  return items.flatMap((item, index) => kept.has(index) ? [{ ...item, row: kept.get(index) }] : []);
}

// Which peaks to label within a window of the panorama, `pxPerDegree` wide per degree, centered on
// `center`: peaks off screen are left out, the highest win where labels would overlap.
export function labelPeaks(sightings, { center, fov, pxPerDegree, rows = 3, gap = 6, charWidth = 6.2, padding = 10 } = {}) {
  const half = fov / 2;
  const items = [];
  for (const sighting of sightings) {
    const offset = azimuthDelta(sighting.azimuth, center);
    if (fov < 360 ? Math.abs(offset) > half : false) continue;
    const name = sighting.peak.name;
    const detail = labelDetail(sighting);
    const width = Math.max(name.length, detail.length) * charWidth + padding;
    const priority = (sighting.peak.kind === 'tower' || sighting.peak.kind === 'mast' ? -10000 : 0) + (sighting.elevation ?? 0);
    // The label stays inside the window; its leader still points at the peak (anchor).
    const anchor = (offset + half) * pxPerDegree;
    const span = fov * pxPerDegree;
    const x = width < span ? Math.min(span - width / 2, Math.max(width / 2, anchor)) : anchor;
    items.push({ sighting, x, anchor, width, priority, name, detail });
  }
  return layoutLabels(items, { rows, gap });
}

export function labelDetail(sighting) {
  const height = sighting.peak.height != null ? `${Math.round(sighting.peak.height)} m tall` : `${Math.round(sighting.elevation).toLocaleString('en-US')} m`;
  return `${height} · ${formatKm(sighting.distance)}`;
}

export function formatKm(meters) {
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(meters < 10000 ? 1 : 0)} km`;
}

export function formatAzimuth(azimuth) {
  const value = normalizeAzimuth(azimuth);
  return `${value.toFixed(1)}° ${compassPoint(value)}`;
}

// Settings from the panel's fields. Text in, numbers out, or an Error that names the field.
export function parseSkylineSettings({ eye, distance, fov, exaggeration = '1', model = 'ground' } = {}) {
  const eyeText = String(eye ?? '').trim();
  const eyeValue = Number(eyeText);
  if (!eyeText || !Number.isFinite(eyeValue) || eyeValue < 0 || eyeValue > skylineLimits.maxEye) {
    throw new Error('Eye height must be between 0 and 1,000 meters.');
  }
  const km = Number(String(distance ?? '').trim());
  if (!Number.isFinite(km) || km * 1000 < skylineLimits.minDistance || km * 1000 > skylineLimits.maxDistance) {
    throw new Error('Choose a distance between 5 and 100 km.');
  }
  const fovValue = Number(String(fov ?? '').trim());
  if (!fieldOfViewChoices.includes(fovValue)) throw new Error('Choose a field of view.');
  const scale = Number(String(exaggeration ?? '').trim());
  if (!exaggerationChoices.includes(scale)) throw new Error('Choose a vertical scale.');
  const surface = model === 'surface';
  const reach = surface ? Math.min(km * 1000, skylineLimits.surfaceMaxDistance) : km * 1000;
  return {
    eyeHeight: eyeValue, maxDistance: reach, fov: fovValue, exaggeration: scale, model: surface ? 'surface' : 'ground',
    shortened: reach < km * 1000
  };
}

// The sun's path through one local day, every `stepMinutes`: [{ time, azimuth, elevation }].
// `position(time, lat, lon)` is sun.js's sunPosition; it is passed in to keep this module testable.
export function sunTrack(dayStart, observer, position, { stepMinutes = 5 } = {}) {
  const points = [];
  for (let minutes = 0; minutes <= 1440; minutes += stepMinutes) {
    const time = dayStart + minutes * 60000;
    const { azimuth, elevation } = position(time, observer.lat, observer.lon);
    points.push({ time, azimuth, elevation });
  }
  return points;
}

// When the sun's centre first clears the computed skyline and when it last drops behind it, as timestamps
// interpolated between track points, or null for either when it never does on that day.
export function sunOverTerrain(track, skyline) {
  const above = point => point.elevation - skylineAt(skyline, point.azimuth);
  let appears = null;
  let disappears = null;
  for (let index = 1; index < track.length; index++) {
    const a = above(track[index - 1]);
    const b = above(track[index]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const t = a === b ? 0 : a / (a - b);
    const time = track[index - 1].time + (track[index].time - track[index - 1].time) * t;
    if (a < 0 && b >= 0 && appears == null) appears = time;
    if (a >= 0 && b < 0) disappears = time;
  }
  const always = track.every(point => above(point) >= 0);
  return { appears, disappears, always, never: !always && appears == null && disappears == null };
}

// Pieces of the sun's path above `bottom` degrees, split where the azimuth wraps past north, in panorama
// coordinates (azimuth, elevation).
export function sunPathSegments(track, bottom = -2) {
  const segments = [];
  let current = [];
  for (let index = 0; index < track.length; index++) {
    const point = track[index];
    const previous = track[index - 1];
    const wraps = previous && Math.abs(point.azimuth - previous.azimuth) > 180;
    if (point.elevation < bottom || wraps) {
      if (current.length > 1) segments.push(current);
      current = [];
      if (point.elevation < bottom) continue;
    }
    current.push(point);
  }
  if (current.length > 1) segments.push(current);
  return segments;
}
