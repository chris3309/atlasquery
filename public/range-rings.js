// Geometry and wording for the range rings tool: circles of true distance around a point, a bearing line and
// an optional cone. Pure functions, no DOM. Distances are geodesic on the WGS84 ellipsoid (see measure.js).
// Paths keep their longitudes continuous instead of wrapping at ±180°, so Leaflet draws a ring that crosses
// the antimeridian in one piece, and a ring around a pole runs once across the map.
import { direct, formatBearing, formatCoordinate, inverse, unwrapLon } from './measure.js';

export const maxRings = 12;
// Just under half the length of a meridian: a larger radius would wrap past the far side of the Earth.
export const maxRadius = 20000000;

const units = [
  { unit: 'nmi', meters: 1852, names: ['nmi', 'nm', 'nautical mile', 'nautical miles'] },
  { unit: 'km', meters: 1000, names: ['km', 'kms', 'kilometer', 'kilometers', 'kilometre', 'kilometres'] },
  { unit: 'm', meters: 1, names: ['m', 'meter', 'meters', 'metre', 'metres'] },
  { unit: 'mi', meters: 1609.344, names: ['mi', 'mile', 'miles'] },
  { unit: 'ft', meters: 0.3048, names: ['ft', 'foot', 'feet'] }
];
const unitByName = new Map(units.flatMap(entry => entry.names.map(name => [name, entry])));

const number = '(\\d+(?:\\.\\d*)?|\\.\\d+)';
const token = new RegExp(`${number}\\s*(nautical\\s+miles?|[a-z]+)?`, 'gi');

function plain(value) {
  return String(Number(value.toFixed(6)));
}

// Reads a list of radii such as "1, 5, 10 km", "500 m 1 mi" or "2nmi; 5 nmi". A number without a unit takes the
// next unit written after it, or else the last one before it, or kilometers when the list names none. Returns
// the rings sorted from smallest to largest, without repeats, or an error to show.
export function parseRadii(text) {
  const source = String(text ?? '').replace(/\band\b/gi, ' ');
  const found = [];
  const rest = source.replace(token, (_, value, name) => {
    found.push({ value: Number(value), name: name ? name.toLowerCase().replace(/\s+/g, ' ') : null });
    return ' ';
  });
  if (/[^\s,;]/.test(rest)) return { rings: [], error: 'Enter radii as numbers with units, such as 1, 5, 10 km.' };
  if (!found.length) return { rings: [], error: 'Enter at least one radius, such as 1, 5, 10 km.' };
  for (const item of found) {
    if (item.name && !unitByName.has(item.name)) {
      return { rings: [], error: `Unknown unit “${item.name}”. Use m, km, mi, ft or nmi.` };
    }
  }
  const rings = [];
  for (let index = 0; index < found.length; index++) {
    const { value } = found[index];
    const name = found[index].name ?? found.slice(index + 1).find(item => item.name)?.name ??
      found.slice(0, index).reverse().find(item => item.name)?.name ?? 'km';
    const { unit, meters } = unitByName.get(name);
    const radius = value * meters;
    if (!(radius > 0)) return { rings: [], error: 'Each radius must be more than zero.' };
    if (radius > maxRadius) return { rings: [], error: 'A radius can be at most 20,000 km, about halfway around the Earth.' };
    if (!rings.some(ring => Math.abs(ring.meters - radius) < 1e-6)) rings.push({ meters: radius, value, unit, label: `${plain(value)} ${unit}` });
  }
  if (rings.length > maxRings) return { rings: [], error: `Enter at most ${maxRings} radii.` };
  rings.sort((first, second) => first.meters - second.meters);
  return { rings, error: null };
}

const compass = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

// Reads a bearing in degrees clockwise from true north ("45", "045°", "45.5 T") or a compass point ("NE").
// Empty means no bearing.
export function parseBearing(text) {
  const value = String(text ?? '').trim();
  if (!value) return { value: null, error: null };
  const point = compass.indexOf(value.toUpperCase());
  if (point >= 0) return { value: point * 22.5, error: null };
  const match = value.match(new RegExp(`^${number}\\s*(?:°|deg|degrees?)?\\s*(?:t|true)?$`, 'i'));
  const degrees = match ? Number(match[1]) : NaN;
  if (!(degrees >= 0 && degrees <= 360)) return { value: null, error: 'Enter the bearing in degrees from true north, 0 to 360, or a compass point such as NE.' };
  return { value: degrees % 360, error: null };
}

// Reads the half-width of a cone either side of the bearing ("10", "±10°"). Empty or zero means no cone.
export function parseSpread(text) {
  const value = String(text ?? '').trim().replace(/^(?:±|\+\/-|\+-)\s*/, '');
  if (!value) return { value: null, error: null };
  const match = value.match(new RegExp(`^${number}\\s*(?:°|deg|degrees?)?$`, 'i'));
  const degrees = match ? Number(match[1]) : NaN;
  if (!(degrees >= 0 && degrees < 180)) return { value: null, error: 'Enter the spread in degrees either side of the bearing, under 180.' };
  return { value: degrees || null, error: null };
}

// Longitude steps larger than this between neighbouring samples are split, which only happens close to a pole.
const maxStep = 3;
const maxDepth = 10;

// Appends points from `start` (already in `out`) to the sample at `endBearing`, splitting the step while it
// jumps too far in longitude, and returns the last point.
function refine(sample, start, endBearing, out, depth = 0) {
  const end = sample(endBearing);
  end.lon = unwrapLon(start.lon, end.lon);
  if (depth < maxDepth && Math.abs(end.lon - start.lon) > maxStep) {
    const middle = refine(sample, start, (start.bearing + endBearing) / 2, out, depth + 1);
    return refine(sample, middle, endBearing, out, depth + 1);
  }
  out.push(end);
  return end;
}

// Moves a whole path by full turns so it sits around the center's longitude.
function recenter(points, lon) {
  let low = Infinity;
  let high = -Infinity;
  for (const point of points) {
    low = Math.min(low, point.lon);
    high = Math.max(high, point.lon);
  }
  const shift = Math.round((lon - (low + high) / 2) / 360) * 360;
  if (shift) for (const point of points) point.lon += shift;
  return points;
}

// Which pole a ring of `meters` around `center` goes around: the one inside it when only one is.
function poleInside(center, meters) {
  const north = inverse(center, { lat: 90, lon: center.lon }).distance < meters;
  const south = inverse(center, { lat: -90, lon: center.lon }).distance < meters;
  return north === south ? null : north ? 'north' : 'south';
}

// The circle of points `meters` from `center`, as a closed path of { lat, lon, bearing } starting due north
// and running clockwise. `enclosesPole` names the pole a ring goes around; such a ring's longitudes span a
// full turn, and its first and last points are the same place a turn apart.
export function ringPath(center, meters, { steps = 180 } = {}) {
  const sample = bearing => ({ ...direct(center, bearing, meters), bearing });
  const first = sample(0);
  const points = [first];
  let last = first;
  for (let index = 1; index <= steps; index++) last = refine(sample, last, index * 360 / steps, points);
  for (const point of points) delete point.finalBearing;
  return { points: recenter(points, center.lon), enclosesPole: poleInside(center, meters) };
}

// Points along the geodesic from `center` along `bearing` for `meters`, with continuous longitudes.
export function bearingPath(center, bearing, meters) {
  const steps = Math.max(2, Math.min(256, Math.ceil(meters / 25000)));
  const points = [{ lat: center.lat, lon: center.lon }];
  for (let index = 1; index <= steps; index++) {
    const { lat, lon } = direct(center, bearing, meters * index / steps);
    points.push({ lat, lon: unwrapLon(points.at(-1).lon, lon) });
  }
  return points;
}

// The cone from `center` out to `meters`, between `bearing - spread` and `bearing + spread`: out along one
// edge, round the arc and back along the other, closed implicitly. `enclosesPole` is true when the cone holds
// a pole, which a filled polygon on a Mercator map cannot show, so draw only its outline then.
export function wedgePath(center, bearing, spread, meters) {
  const from = bearing - spread;
  const to = bearing + spread;
  const out = bearingPath(center, from, meters);
  const sample = value => ({ ...direct(center, value, meters), bearing: value });
  const arc = [{ ...out.at(-1), bearing: from }];
  let last = arc[0];
  // About one sample every 2° of arc, refined near a pole.
  const steps = Math.max(2, Math.ceil(spread));
  for (let index = 1; index <= steps; index++) last = refine(sample, last, from + (to - from) * index / steps, arc);
  const back = bearingPath(center, to, meters).reverse();
  const points = [...out];
  for (const point of [...arc.slice(1), ...back.slice(1)]) {
    points.push({ lat: point.lat, lon: unwrapLon(points.at(-1).lon, point.lon) });
  }
  // Going round the outline and coming back to the center a full turn of longitude away means a pole is inside.
  const enclosesPole = Math.abs(points.at(-1).lon - center.lon) > 180;
  points.pop();
  return { points, enclosesPole };
}

// The point of a ring path nearest a bearing, for its distance label.
export function labelPoint(path, bearing) {
  const gap = point => Math.abs(((point.bearing - bearing) % 360 + 540) % 360 - 180);
  return path.reduce((best, point) => (point.bearing != null && gap(point) < gap(best) ? point : best), path[0]);
}

// Where the ring labels sit: due north, or opposite the bearing so they stay clear of the line and cone.
export function labelBearing(bearing) {
  return bearing == null ? 0 : (bearing + 180) % 360;
}

// Plain-text summary for the clipboard.
export function rangeText({ center, source, rings, bearing = null, spread = null, locale }) {
  const lines = ['Range rings (geodesic, WGS84)', `Center: ${formatCoordinate(center)}${source ? ` (${source})` : ''}`];
  lines.push(`Rings: ${rings.map(ring => ring.label).join(', ')}`);
  if (bearing != null) {
    lines.push(`Bearing: ${formatBearing(bearing, locale)} true`);
    if (spread != null) lines.push(`Cone: ±${plain(spread)}°, ${formatBearing(bearing - spread, locale)} to ${formatBearing(bearing + spread, locale)}`);
    lines.push('Along the bearing (lat, lon):');
    for (const ring of rings) lines.push(`${ring.label}: ${formatCoordinate(direct(center, bearing, ring.meters))}`);
    if (spread != null && rings.length) {
      const largest = rings.at(-1);
      lines.push(`Cone edges at ${largest.label}:`);
      for (const edge of [bearing - spread, bearing + spread]) {
        lines.push(`${formatBearing(edge, locale)}: ${formatCoordinate(direct(center, edge, largest.meters))}`);
      }
    }
  }
  return lines.join('\n');
}

