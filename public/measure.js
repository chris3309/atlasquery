// Geodesic math and wording for the map's measure tool. Pure functions, no DOM.
// Distances and bearings use Vincenty's inverse formula on the WGS84 ellipsoid (sub-millimeter for
// most pairs). Where it does not converge, which happens only for nearly antipodal points, the path is
// split at its spherical midpoint and each half solved again, with a haversine answer as the last resort.
// Areas use the spherical excess on the authalic sphere, the sphere with the ellipsoid's surface area,
// after mapping latitudes to authalic latitudes, which keeps areas well within 0.1% up to country scale.

export const wgs84 = Object.freeze({ a: 6378137, f: 1 / 298.257223563 });
const { a, f } = wgs84;
const b = a * (1 - f);
const e2 = f * (2 - f);
const e = Math.sqrt(e2);
// IUGG mean radius, used only by the haversine fallback.
export const meanRadius = (2 * a + b) / 3;
const radians = Math.PI / 180;
const degrees = 180 / Math.PI;

// Longitude in [-180, 180).
export function normalizeLon(lon) {
  return ((lon + 180) % 360 + 360) % 360 - 180;
}

// The copy of `lon` closest to `reference`, so a line drawn from reference never wraps the long way.
export function unwrapLon(reference, lon) {
  return reference + normalizeLon(lon - reference);
}

const normalizeBearing = value => (value % 360 + 360) % 360;

export function validPoint(point) {
  return Boolean(point) && Number.isFinite(point.lat) && Number.isFinite(point.lon) && Math.abs(point.lat) <= 90;
}

// Great-circle distance and initial bearing on a sphere of the mean radius.
export function haversine(from, to, radius = meanRadius) {
  const p1 = from.lat * radians;
  const p2 = to.lat * radians;
  const dp = p2 - p1;
  const dl = normalizeLon(to.lon - from.lon) * radians;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  const distance = 2 * radius * Math.asin(Math.min(1, Math.sqrt(h)));
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return { distance, bearing: distance ? normalizeBearing(Math.atan2(y, x) * degrees) : 0, method: 'haversine' };
}

// Vincenty's inverse problem. Returns null when the iteration does not converge.
export function vincenty(from, to, { maxIterations = 200, tolerance = 1e-12 } = {}) {
  const L = normalizeLon(to.lon - from.lon) * radians;
  const U1 = Math.atan((1 - f) * Math.tan(from.lat * radians));
  const U2 = Math.atan((1 - f) * Math.tan(to.lat * radians));
  const sinU1 = Math.sin(U1);
  const cosU1 = Math.cos(U1);
  const sinU2 = Math.sin(U2);
  const cosU2 = Math.cos(U2);
  let lambda = L;
  let sinLambda;
  let cosLambda;
  let sinSigma;
  let cosSigma;
  let sigma;
  let cos2Alpha;
  let cos2SigmaM;
  for (let iteration = 0; iteration < maxIterations; iteration++) {
    sinLambda = Math.sin(lambda);
    cosLambda = Math.cos(lambda);
    const t = cosU1 * sinU2 - sinU1 * cosU2 * cosLambda;
    sinSigma = Math.sqrt((cosU2 * sinLambda) ** 2 + t * t);
    if (sinSigma === 0) return { distance: 0, bearing: 0, finalBearing: 0, method: 'vincenty' };
    cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosLambda;
    sigma = Math.atan2(sinSigma, cosSigma);
    const sinAlpha = cosU1 * cosU2 * sinLambda / sinSigma;
    cos2Alpha = 1 - sinAlpha * sinAlpha;
    // On the equator cos²α is 0 and the term drops out.
    cos2SigmaM = cos2Alpha === 0 ? 0 : cosSigma - 2 * sinU1 * sinU2 / cos2Alpha;
    const C = f / 16 * cos2Alpha * (4 + f * (4 - 3 * cos2Alpha));
    const previous = lambda;
    lambda = L + (1 - C) * f * sinAlpha * (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)));
    if (Math.abs(lambda) > Math.PI) return null;
    if (Math.abs(lambda - previous) < tolerance) {
      const u2 = cos2Alpha * (a * a - b * b) / (b * b);
      const A = 1 + u2 / 16384 * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
      const B = u2 / 1024 * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
      const deltaSigma = B * sinSigma * (cos2SigmaM + B / 4 * (cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)
        - B / 6 * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)));
      const distance = b * A * (sigma - deltaSigma);
      const bearing = Math.atan2(cosU2 * sinLambda, cosU1 * sinU2 - sinU1 * cosU2 * cosLambda) * degrees;
      const finalBearing = Math.atan2(cosU1 * sinLambda, -sinU1 * cosU2 + cosU1 * sinU2 * cosLambda) * degrees;
      return { distance, bearing: normalizeBearing(bearing), finalBearing: normalizeBearing(finalBearing), method: 'vincenty' };
    }
  }
  return null;
}

// Vincenty's direct problem: the point `meters` from `from` along the geodesic that leaves it at `initial`
// degrees clockwise from true north, with the bearing on arrival. The returned longitude is the copy closest
// to `from.lon`, so a path built from `from` never jumps across the map. It converges for any distance.
export function direct(from, initial, meters, { maxIterations = 200, tolerance = 1e-12 } = {}) {
  const alpha1 = normalizeBearing(initial) * radians;
  const sinAlpha1 = Math.sin(alpha1);
  const cosAlpha1 = Math.cos(alpha1);
  // Keep a point on a pole a hair off it, where reduced latitude and bearing still mean something.
  const lat = Math.max(-90 + 1e-9, Math.min(90 - 1e-9, from.lat));
  const tanU1 = (1 - f) * Math.tan(lat * radians);
  const cosU1 = 1 / Math.sqrt(1 + tanU1 * tanU1);
  const sinU1 = tanU1 * cosU1;
  const sigma1 = Math.atan2(tanU1, cosAlpha1);
  const sinAlpha = cosU1 * sinAlpha1;
  const cos2Alpha = 1 - sinAlpha * sinAlpha;
  const u2 = cos2Alpha * (a * a - b * b) / (b * b);
  const A = 1 + u2 / 16384 * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
  const B = u2 / 1024 * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
  let sigma = meters / (b * A);
  let sinSigma;
  let cosSigma;
  let cos2SigmaM;
  for (let iteration = 0; iteration < maxIterations; iteration++) {
    cos2SigmaM = Math.cos(2 * sigma1 + sigma);
    sinSigma = Math.sin(sigma);
    cosSigma = Math.cos(sigma);
    const deltaSigma = B * sinSigma * (cos2SigmaM + B / 4 * (cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)
      - B / 6 * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)));
    const previous = sigma;
    sigma = meters / (b * A) + deltaSigma;
    if (Math.abs(sigma - previous) < tolerance) break;
  }
  cos2SigmaM = Math.cos(2 * sigma1 + sigma);
  sinSigma = Math.sin(sigma);
  cosSigma = Math.cos(sigma);
  const x = sinU1 * sinSigma - cosU1 * cosSigma * cosAlpha1;
  const lat2 = Math.atan2(sinU1 * cosSigma + cosU1 * sinSigma * cosAlpha1, (1 - f) * Math.sqrt(sinAlpha * sinAlpha + x * x));
  const lambda = Math.atan2(sinSigma * sinAlpha1, cosU1 * cosSigma - sinU1 * sinSigma * cosAlpha1);
  const C = f / 16 * cos2Alpha * (4 + f * (4 - 3 * cos2Alpha));
  const L = lambda - (1 - C) * f * sinAlpha * (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)));
  return {
    lat: lat2 * degrees,
    lon: unwrapLon(from.lon, from.lon + L * degrees),
    finalBearing: normalizeBearing(Math.atan2(sinAlpha, -x) * degrees)
  };
}

// Midpoint of the great circle between two points on the unit sphere.
function sphericalMidpoint(from, to) {
  const vector = point => {
    const p = point.lat * radians;
    const l = point.lon * radians;
    return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
  };
  const [x1, y1, z1] = vector(from);
  const [x2, y2, z2] = vector(to);
  const x = x1 + x2;
  const y = y1 + y2;
  const z = z1 + z2;
  const length = Math.hypot(x, y, z);
  if (length < 1e-9) return null;
  return { lat: Math.asin(z / length) * degrees, lon: Math.atan2(y, x) * degrees };
}

// For nearly antipodal points: any path through a waypoint M is at least as long as the geodesic and
// equal to it when M lies on the geodesic, and both halves are short enough for Vincenty to converge.
// A pattern search moves M until the two halves are shortest. Returns null if it cannot get started.
function splitInverse(from, to) {
  const legs = middle => {
    const first = vincenty(from, middle);
    const second = first && vincenty(middle, to);
    return second ? { distance: first.distance + second.distance, bearing: first.bearing } : null;
  };
  // Exactly antipodal points have no single great-circle midpoint; a meridian through a pole is a geodesic.
  let middle = sphericalMidpoint(from, to) ?? { lat: 90, lon: from.lon };
  let best = legs(middle);
  if (!best) return null;
  for (let step = 4; step > 1e-9; step /= 2) {
    let moved = true;
    while (moved) {
      moved = false;
      for (const [dLat, dLon] of [[step, 0], [-step, 0], [0, step], [0, -step]]) {
        const candidate = { lat: Math.max(-90, Math.min(90, middle.lat + dLat)), lon: middle.lon + dLon };
        const tried = legs(candidate);
        if (tried && tried.distance < best.distance - 1e-6) {
          middle = candidate;
          best = tried;
          moved = true;
          break;
        }
      }
    }
  }
  return { ...best, method: 'vincenty-split' };
}

// Distance in meters and initial bearing in degrees clockwise from true north, from `from` to `to`.
export function inverse(from, to) {
  return vincenty(from, to) ?? splitInverse(from, to) ?? haversine(from, to);
}

export function distance(from, to) {
  return inverse(from, to).distance;
}

export function bearing(from, to) {
  return inverse(from, to).bearing;
}

// Points along the great circle between two points, for drawing a segment that follows the Earth's
// curve on a Mercator map. Longitudes stay continuous from `from.lon`, so lines never jump across the map.
export function geodesicPath(from, to, maxStepMeters = 50000) {
  const total = haversine(from, to).distance;
  const steps = Math.min(256, Math.max(1, Math.ceil(total / maxStepMeters)));
  if (steps === 1) return [{ lat: from.lat, lon: from.lon }, { lat: to.lat, lon: unwrapLon(from.lon, to.lon) }];
  const p1 = from.lat * radians;
  const l1 = from.lon * radians;
  const p2 = to.lat * radians;
  const l2 = to.lon * radians;
  const delta = total / meanRadius;
  const sinDelta = Math.sin(delta);
  const points = [];
  let previous = from.lon;
  for (let step = 0; step <= steps; step++) {
    const t = step / steps;
    const A = Math.sin((1 - t) * delta) / sinDelta;
    const B = Math.sin(t * delta) / sinDelta;
    const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
    const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
    const z = A * Math.sin(p1) + B * Math.sin(p2);
    const lon = unwrapLon(previous, Math.atan2(y, x) * degrees);
    points.push({ lat: Math.atan2(z, Math.hypot(x, y)) * degrees, lon });
    previous = lon;
  }
  // Pin the ends to the clicked points, free of rounding.
  points[0] = { lat: from.lat, lon: from.lon };
  points[steps] = { lat: to.lat, lon: unwrapLon(points[steps - 1].lon, to.lon) };
  return points;
}

// Authalic latitude: the latitude on the equal-area sphere with the same area poleward of it.
function q(sinPhi) {
  return (1 - e2) * (sinPhi / (1 - e2 * sinPhi * sinPhi) - Math.log((1 - e * sinPhi) / (1 + e * sinPhi)) / (2 * e));
}
const qPole = q(1);
export const authalicRadius = a * Math.sqrt(qPole / 2);

function authalicLatitude(lat) {
  return Math.asin(Math.max(-1, Math.min(1, q(Math.sin(lat * radians)) / qPole)));
}

// Area in square meters enclosed by a ring of points (closed implicitly), with great-circle edges on
// the authalic sphere. Self-intersecting rings give the net area. Works for rings that do not contain
// a pole, which covers any shape drawn at city to country scale.
export function polygonArea(points) {
  const ring = points.filter(validPoint);
  if (ring.length < 3) return 0;
  let excess = 0;
  for (let index = 0; index < ring.length; index++) {
    const from = ring[index];
    const to = ring[(index + 1) % ring.length];
    const t1 = Math.tan(authalicLatitude(from.lat) / 2);
    const t2 = Math.tan(authalicLatitude(to.lat) / 2);
    const dl = normalizeLon(to.lon - from.lon) * radians;
    excess += 2 * Math.atan2(Math.tan(dl / 2) * (t1 + t2), 1 + t1 * t2);
  }
  let area = Math.abs(excess) * authalicRadius ** 2;
  const sphere = 4 * Math.PI * authalicRadius ** 2;
  if (area > sphere / 2) area = sphere - area;
  return area;
}

// Everything the tool shows for a list of points: each leg, the running total, the last leg's bearing,
// and the area and perimeter when the shape is closed.
export function measurePath(points, { closed = false } = {}) {
  const path = points.filter(validPoint);
  const legs = [];
  let total = 0;
  for (let index = 1; index < path.length; index++) {
    const leg = inverse(path[index - 1], path[index]);
    total += leg.distance;
    legs.push({ distance: leg.distance, bearing: leg.bearing, total });
  }
  const result = { points: path.length, legs, total, bearing: legs.length ? legs.at(-1).bearing : null, closed: false };
  if (closed && path.length >= 3) {
    const closing = inverse(path.at(-1), path[0]);
    result.closed = true;
    result.closingLeg = { distance: closing.distance, bearing: closing.bearing };
    result.perimeter = total + closing.distance;
    result.area = polygonArea(path);
  }
  return result;
}

export const unitSystems = ['metric', 'imperial'];
const feetPerMeter = 1 / 0.3048;
const metersPerMile = 1609.344;
const squareMetersPerAcre = 4046.8564224;
const squareMetersPerSquareMile = metersPerMile ** 2;

function number(value, digits, locale) {
  return value.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

// A value's size as its label shows it, rounded to `digits` decimals, so a unit or decimal choice made
// on it agrees with the printed number: 999.6 m prints as 1.00 km, not 1,000 m.
const shown = (value, digits) => Number(Math.abs(value).toFixed(digits));

// Fewer decimals as the number grows, so labels stay short: 1.23, 12.3, 123. Judged after rounding,
// so 9.996 reads 10.0 rather than 10.00.
function scaledDigits(value) {
  return shown(value, 2) < 10 ? 2 : shown(value, 1) < 100 ? 1 : 0;
}

function scaled(value, locale) {
  return number(value, scaledDigits(value), locale);
}

// Whether a value still reads below a limit once rounded the way scaled() prints it.
const scaledBelow = (value, limit) => shown(value, scaledDigits(value)) < limit;

export function formatLength(meters, units = 'metric', locale) {
  if (!Number.isFinite(meters)) return '';
  if (units === 'imperial') {
    const feet = meters * feetPerMeter;
    return shown(feet, 0) < 1000 ? `${number(feet, 0, locale)} ft` : `${scaled(meters / metersPerMile, locale)} mi`;
  }
  const digits = shown(meters, 1) < 10 ? 1 : 0;
  if (shown(meters, digits) < 1000) return `${number(meters, digits, locale)} m`;
  return `${scaled(meters / 1000, locale)} km`;
}

export function formatArea(squareMeters, units = 'metric', locale) {
  if (!Number.isFinite(squareMeters)) return '';
  if (units === 'imperial') {
    const acres = squareMeters / squareMetersPerAcre;
    // 640 acres make a square mile.
    return scaledBelow(acres, 640)
      ? `${scaled(acres, locale)} acres`
      : `${scaled(squareMeters / squareMetersPerSquareMile, locale)} mi²`;
  }
  if (shown(squareMeters, 0) < 1e4) return `${number(squareMeters, 0, locale)} m²`;
  if (scaledBelow(squareMeters / 1e4, 100)) return `${scaled(squareMeters / 1e4, locale)} ha`;
  return `${scaled(squareMeters / 1e6, locale)} km²`;
}

const compass = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

export function compassPoint(value) {
  return compass[Math.round(normalizeBearing(value) / 22.5) % 16];
}

export function formatBearing(value, locale) {
  if (!Number.isFinite(value)) return '';
  // Round first so 359.96° reads 0.0° N rather than 360.0° N.
  const rounded = Math.round(normalizeBearing(value) * 10) / 10 % 360;
  return `${number(rounded, 1, locale)}° ${compassPoint(rounded)}`;
}

// Six decimals, without the "-0.000000" that toFixed gives a tiny negative number.
const coordinateText = value => (Math.abs(value) < 5e-7 ? 0 : value).toFixed(6);

export function formatCoordinate(point) {
  return `${coordinateText(point.lat)}, ${coordinateText(normalizeLon(point.lon))}`;
}

// Plain-text summary for the clipboard.
export function measurementText(points, { closed = false, units = 'metric', locale } = {}) {
  const path = points.filter(validPoint);
  const result = measurePath(path, { closed });
  const length = value => formatLength(value, units, locale);
  const lines = [];
  if (result.closed) {
    lines.push(`Area: ${formatArea(result.area, units, locale)}`, `Perimeter: ${length(result.perimeter)}`);
  } else {
    lines.push(`Distance: ${length(result.total)}`);
  }
  result.legs.forEach((leg, index) => {
    lines.push(`Leg ${index + 1}: ${length(leg.distance)}, bearing ${formatBearing(leg.bearing, locale)}, total ${length(leg.total)}`);
  });
  if (result.closed) {
    lines.push(`Leg ${result.legs.length + 1} (closing): ${length(result.closingLeg.distance)}, bearing ${formatBearing(result.closingLeg.bearing, locale)}`);
  }
  lines.push('Points (lat, lon, WGS84):', ...path.map(formatCoordinate));
  return lines.join('\n');
}
