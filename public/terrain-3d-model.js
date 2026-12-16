// Pure helpers for the 3D terrain view: camera, exaggeration, orbit, basemap sources and the
// GeoJSON that draws query results as glowing beacons. No DOM or map library here, so Node tests run them.

export const defaultPitch = 60;
export const defaultBearing = -20;
export const minExaggeration = 1;
export const maxExaggeration = 3;
export const defaultExaggeration = 1.5;
export const orbitDegreesPerSecond = 4;
export const max3dResults = 2000;
export const exaggerationKey = 'atlas-query-3d-exaggeration';
export const orbitKey = 'atlas-query-3d-orbit';
const maxLatitude = 85.0511;
const earthCircumference = 40075016.686;
const radians = degrees => degrees * Math.PI / 180;
const round = (value, digits = 6) => Number(value.toFixed(digits));

export function wrapLongitude(lng) {
  const wrapped = ((lng + 180) % 360 + 360) % 360 - 180;
  return wrapped === -180 && lng > 0 ? 180 : wrapped;
}

// Leaflet draws 256-pixel tiles and MapLibre 512-pixel ones, so the same view is one zoom level lower in MapLibre.
// The center comes from the Leaflet bounds, which may cross the antimeridian (east < west after wrapping).
export function cameraFromLeaflet({ south, west, north, east, zoom }, { pitch = 0, bearing = 0 } = {}) {
  if (![south, west, north, east, zoom].every(Number.isFinite)) throw new Error('A camera needs finite bounds and zoom.');
  const lat = Math.max(-maxLatitude, Math.min(maxLatitude, (south + north) / 2));
  const lng = wrapLongitude(west + (east - west) / 2);
  return {
    center: [round(lng), round(lat)],
    zoom: round(Math.max(0, Math.min(22, zoom - 1)), 3),
    pitch,
    bearing
  };
}

// Reads a slider value or a stored preference; anything unreadable falls back to the default.
export function clampExaggeration(value) {
  if (value === null || value === undefined || value === '') return defaultExaggeration;
  const number = Number(value);
  if (!Number.isFinite(number)) return defaultExaggeration;
  return Math.round(Math.max(minExaggeration, Math.min(maxExaggeration, number)) * 10) / 10;
}

export function formatExaggeration(value) {
  return `${clampExaggeration(value).toFixed(1)}×`;
}

export function orbitPreference(stored) {
  return stored === 'on';
}

// Turns the bearing by the orbit speed over the elapsed time, kept in (-180, 180].
export function orbitBearing(bearing, elapsedMs, degreesPerSecond = orbitDegreesPerSecond) {
  const step = Math.max(0, Math.min(elapsedMs, 250)) / 1000 * degreesPerSecond;
  let next = ((bearing + step + 180) % 360 + 360) % 360 - 180;
  if (next === -180) next = 180;
  return round(next, 4);
}

// Leaflet tile templates use {z}/{x}/{y} like MapLibre; subdomain ({s}) or retina ({r}) placeholders don't carry over.
export function tileTemplate(url) {
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) return null;
  const placeholders = url.match(/\{[^}]*\}/g) ?? [];
  if (!placeholders.every(item => ['{z}', '{x}', '{y}'].includes(item))) return null;
  if (!['{z}', '{x}', '{y}'].every(item => url.includes(item))) return null;
  return url;
}

export function vectorStyleUrl(basemap) {
  return 'https://tiles.openfreemap.org/styles/' + (basemap === 'light' ? 'positron' : 'dark');
}

// Sky, horizon haze and fog in the app's palette: a dark teal dusk, or a pale haze over the light basemap.
export function skyFor(basemap) {
  const light = basemap === 'light';
  return {
    'sky-color': light ? '#cfe3ea' : '#0b1116',
    'horizon-color': light ? '#eaf6f3' : '#1d4a43',
    'fog-color': light ? '#dfeef0' : '#0f1419',
    'sky-horizon-blend': .55,
    'horizon-fog-blend': .7,
    'fog-ground-blend': light ? .6 : .45,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 10, 1, 13, .2]
  };
}

// Hillshade tuned per basemap: teal-lit ridges on the dark map, softer shading over imagery and the light map.
export function hillshadeFor(basemap) {
  if (basemap === 'light') return { 'hillshade-shadow-color': '#5b6b76', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#8aa3ad', 'hillshade-exaggeration': .35 };
  if (basemap === 'dark') return { 'hillshade-shadow-color': '#05080b', 'hillshade-highlight-color': 'rgba(92, 228, 200, 0.22)', 'hillshade-accent-color': '#193c37', 'hillshade-exaggeration': .55 };
  return { 'hillshade-shadow-color': 'rgba(3, 6, 9, 0.55)', 'hillshade-highlight-color': 'rgba(255, 255, 255, 0.12)', 'hillshade-accent-color': 'rgba(0, 0, 0, 0.2)', 'hillshade-exaggeration': .25 };
}

function eachPosition(coordinates, visit) {
  if (!Array.isArray(coordinates)) return;
  if (coordinates.length >= 2 && typeof coordinates[0] === 'number') {
    if (Number.isFinite(coordinates[0]) && Number.isFinite(coordinates[1])) visit(coordinates[0], coordinates[1]);
    return;
  }
  for (const item of coordinates) eachPosition(item, visit);
}

function geometryPositions(geometry, visit) {
  if (!geometry) return;
  if (geometry.type === 'GeometryCollection') {
    for (const item of geometry.geometries ?? []) geometryPositions(item, visit);
  } else {
    eachPosition(geometry.coordinates, visit);
  }
}

// The middle of a geometry's bounding box, the same point the app uses for lines and areas elsewhere.
export function representativePoint(geometry) {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  geometryPositions(geometry, (lng, lat) => {
    west = Math.min(west, lng);
    east = Math.max(east, lng);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  });
  if (!Number.isFinite(west)) return null;
  return [round((west + east) / 2), round((south + north) / 2)];
}

// Ground meters per CSS pixel at a Leaflet zoom level.
export function metersPerPixel(lat, zoom) {
  return earthCircumference * Math.cos(radians(lat)) / (256 * 2 ** zoom);
}

function square([lng, lat], halfMeters) {
  const dLat = halfMeters / 111320;
  const dLng = halfMeters / (111320 * Math.max(.01, Math.cos(radians(lat))));
  const ring = [[lng - dLng, lat - dLat], [lng + dLng, lat - dLat], [lng + dLng, lat + dLat], [lng - dLng, lat + dLat], [lng - dLng, lat - dLat]];
  return { type: 'Polygon', coordinates: [ring.map(([x, y]) => [round(x, 7), round(y, 7)])] };
}

// Query results as one FeatureCollection for the 3D view, each feature tagged with `kind`:
// `point` (a glowing dot at the result), `pillar` (a thin column above it, sized to look the same at the
// opening zoom), `area` (a low translucent extrusion of a polygon result) and `line` (a glowing line).
// In a "Changes since" comparison, results marked `removed` are gone today, so they are left out.
const present = feature => feature?.properties?.change !== 'removed';

export function results3d(features, { zoom = 14, limit = max3dResults } = {}) {
  const output = [];
  let count = 0;
  for (const feature of Array.isArray(features) ? features : []) {
    if (count >= limit) break;
    if (!present(feature)) continue;
    const geometry = feature?.geometry;
    const point = representativePoint(geometry);
    if (!point) continue;
    count++;
    const id = String(feature.id ?? count);
    const name = typeof feature.properties?.tags?.name === 'string' ? feature.properties.tags.name : '';
    const pixel = Math.max(.05, metersPerPixel(point[1], zoom));
    const pillarHeight = round(Math.min(3000, Math.max(12, pixel * 70)), 1);
    output.push({ type: 'Feature', properties: { kind: 'point', id, name }, geometry: { type: 'Point', coordinates: point } });
    output.push({ type: 'Feature', properties: { kind: 'pillar', id, name, height: pillarHeight }, geometry: square(point, Math.max(1, pixel * 2.5)) });
    if (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') {
      output.push({ type: 'Feature', properties: { kind: 'area', id, name, height: round(pillarHeight / 4, 1) }, geometry });
    } else if (geometry.type === 'LineString' || geometry.type === 'MultiLineString') {
      output.push({ type: 'Feature', properties: { kind: 'line', id, name }, geometry });
    }
  }
  const total = Array.isArray(features) ? features.filter(feature => present(feature) && representativePoint(feature?.geometry)).length : 0;
  return { collection: { type: 'FeatureCollection', features: output }, shown: count, total };
}

// Makes every child of `container` except `keep` inert, so Tab, clicks and screen readers skip the 2D map,
// its controls and overlays under the 3D view. Returns a function that undoes it; children that were
// already inert stay inert.
export function inertExcept(container, keep) {
  const changed = [];
  for (const child of Array.from(container?.children ?? [])) {
    if (child === keep || child.inert) continue;
    child.inert = true;
    changed.push(child);
  }
  return () => {
    for (const child of changed) child.inert = false;
  };
}

export function describeResults3d({ shown, total }) {
  if (!total) return 'No results yet. Run a query to raise them here.';
  const noun = total === 1 ? 'result' : 'results';
  return shown < total ? `${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} ${noun} in 3D` : `${total.toLocaleString('en-US')} ${noun} in 3D`;
}
