// Coordinate formats for the map's heads-up display: signed decimal degrees, degrees-minutes-seconds, MGRS and
// plus codes (Open Location Code),
// plus the zoom label and a metric scale bar. Pure functions on WGS84 latitude and longitude, so they run in Node.

const a = 6378137;
const f = 1 / 298.257223563;
const k0 = 0.9996;
const e = Math.sqrt(f * (2 - f));
const n = f / (2 - f);
// Krüger series to n⁶ (Karney 2011), accurate to well under a millimetre within a UTM zone.
const A = a / (1 + n) * (1 + n ** 2 / 4 + n ** 4 / 64 + n ** 6 / 256);
const alpha = [
  n / 2 - 2 / 3 * n ** 2 + 5 / 16 * n ** 3 + 41 / 180 * n ** 4 - 127 / 288 * n ** 5 + 7891 / 37800 * n ** 6,
  13 / 48 * n ** 2 - 3 / 5 * n ** 3 + 557 / 1440 * n ** 4 + 281 / 630 * n ** 5 - 1983433 / 1935360 * n ** 6,
  61 / 240 * n ** 3 - 103 / 140 * n ** 4 + 15061 / 26880 * n ** 5 + 167603 / 181440 * n ** 6,
  49561 / 161280 * n ** 4 - 179 / 168 * n ** 5 + 6601661 / 7257600 * n ** 6,
  34729 / 80640 * n ** 5 - 3418889 / 1995840 * n ** 6,
  212378941 / 319334400 * n ** 6
];
// The inverse series (Karney 2011, eq. 36), from grid coordinates back to the conformal sphere.
const beta = [
  n / 2 - 2 / 3 * n ** 2 + 37 / 96 * n ** 3 - 1 / 360 * n ** 4 - 81 / 512 * n ** 5 + 96199 / 604800 * n ** 6,
  1 / 48 * n ** 2 + 1 / 15 * n ** 3 - 437 / 1440 * n ** 4 + 46 / 105 * n ** 5 - 1118711 / 3870720 * n ** 6,
  17 / 480 * n ** 3 - 37 / 840 * n ** 4 - 209 / 4480 * n ** 5 + 5569 / 90720 * n ** 6,
  4397 / 161280 * n ** 4 - 11 / 504 * n ** 5 - 830251 / 7257600 * n ** 6,
  4583 / 161280 * n ** 5 - 108847 / 3991680 * n ** 6,
  20648693 / 638668800 * n ** 6
];
const radians = Math.PI / 180;
const latitudeBands = 'CDEFGHJKLMNPQRSTUVWXX';
const columnLetters = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
const rowLetters = 'ABCDEFGHJKLMNPQRSTUV';
// Web Mercator's equator length, the basis of Leaflet's tile scale.
const equatorMeters = 2 * Math.PI * 6378137;

export const coordinateFormats = ['dd', 'dms', 'mgrs', 'plus'];
export const formatLabels = { dd: 'DD', dms: 'DMS', mgrs: 'MGRS', plus: 'PLUS' };
export const formatNames = { dd: 'decimal degrees', dms: 'degrees, minutes and seconds', mgrs: 'MGRS', plus: 'plus code' };

function validPoint(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90;
}

// Brings any longitude into [-180, 180), so 180° E and 180° W are the same meridian.
export function wrapLongitude(lng) {
  return ((lng + 180) % 360 + 360) % 360 - 180;
}

export function nextFormat(format) {
  return coordinateFormats[(coordinateFormats.indexOf(format) + 1) % coordinateFormats.length];
}

// Signed degrees, latitude first, the form map services accept when pasted.
export function formatDecimal(lat, lng, digits = 5) {
  if (!validPoint(lat, lng)) return '';
  const fixed = value => {
    const text = value.toFixed(digits);
    return Number(text) === 0 ? (0).toFixed(digits) : text;
  };
  return `${fixed(lat)}, ${fixed(wrapLongitude(lng))}`;
}

// Splits degrees into whole degrees, minutes and seconds after rounding the seconds, so 59.9999° to whole seconds is 60°00'00".
export function toDms(value, secondDigits = 1) {
  const scale = 10 ** secondDigits;
  const units = Math.round(Math.abs(value) * 3600 * scale);
  const degrees = Math.floor(units / (3600 * scale));
  const minutes = Math.floor(units / (60 * scale)) % 60;
  const seconds = (units % (60 * scale)) / scale;
  return { degrees, minutes, seconds, negative: value < 0 && units > 0 };
}

function dmsPart(value, positive, negative, secondDigits) {
  const { degrees, minutes, seconds, negative: south } = toDms(value, secondDigits);
  const secondText = seconds.toFixed(secondDigits).padStart(secondDigits ? secondDigits + 3 : 2, '0');
  return `${degrees}°${String(minutes).padStart(2, '0')}'${secondText}"${south ? negative : positive}`;
}

export function formatDms(lat, lng, secondDigits = 1) {
  if (!validPoint(lat, lng)) return '';
  return `${dmsPart(lat, 'N', 'S', secondDigits)} ${dmsPart(wrapLongitude(lng), 'E', 'W', secondDigits)}`;
}

// The UTM zone, including the wider zones over southwest Norway (32V) and Svalbard (31X, 33X, 35X, 37X).
export function utmZone(lat, lng) {
  const lon = wrapLongitude(lng);
  let zone = Math.floor((lon + 180) / 6) + 1;
  if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) zone = 32;
  if (lat >= 72 && lat <= 84 && lon >= 0 && lon < 42) zone = lon < 9 ? 31 : lon < 21 ? 33 : lon < 33 ? 35 : 37;
  return zone;
}

export function latitudeBand(lat) {
  if (!(lat >= -80 && lat <= 84)) return '';
  return latitudeBands[Math.min(Math.floor(lat / 8 + 10), latitudeBands.length - 1)];
}

// Latitude and longitude to UTM easting and northing in metres. Defined from 80° S to 84° N, where MGRS uses it.
export function toUtm(lat, lng, zone = utmZone(lat, lng)) {
  if (!validPoint(lat, lng) || lat < -80 || lat > 84) return null;
  const lon = wrapLongitude(lng);
  let lambda = (lon - ((zone - 1) * 6 - 180 + 3)) * radians;
  if (lambda < -Math.PI) lambda += 2 * Math.PI;
  if (lambda > Math.PI) lambda -= 2 * Math.PI;
  const phi = lat * radians;
  const tau = Math.tan(phi);
  const sigma = Math.sinh(e * Math.atanh(e * tau / Math.sqrt(1 + tau * tau)));
  const tauPrime = tau * Math.sqrt(1 + sigma * sigma) - sigma * Math.sqrt(1 + tau * tau);
  const xiPrime = Math.atan2(tauPrime, Math.cos(lambda));
  const etaPrime = Math.asinh(Math.sin(lambda) / Math.sqrt(tauPrime * tauPrime + Math.cos(lambda) ** 2));
  let xi = xiPrime;
  let eta = etaPrime;
  alpha.forEach((coefficient, index) => {
    const j = 2 * (index + 1);
    xi += coefficient * Math.sin(j * xiPrime) * Math.cosh(j * etaPrime);
    eta += coefficient * Math.cos(j * xiPrime) * Math.sinh(j * etaPrime);
  });
  return {
    zone,
    hemisphere: lat < 0 ? 'S' : 'N',
    easting: 500000 + k0 * A * eta,
    northing: (lat < 0 ? 10000000 : 0) + k0 * A * xi
  };
}

// MGRS with the WGS84 (AA) lettering. Digits are truncated, as the standard requires, so a 1 m reference holds the point.
// Returns '' outside 80° S to 84° N, where the polar UPS grid applies instead.
export function toMgrs(lat, lng, digits = 5) {
  const band = latitudeBand(lat);
  const utm = band && toUtm(lat, lng);
  if (!utm) return '';
  const { zone, easting, northing } = utm;
  const column = columnLetters[(zone - 1) % 3][Math.floor(easting / 100000) - 1];
  const row = rowLetters[(Math.floor(northing / 100000) + (zone % 2 === 0 ? 5 : 0)) % 20];
  if (!column || !row) return '';
  const step = 10 ** (5 - digits);
  const part = value => String(Math.floor(Math.floor(value % 100000) / step)).padStart(digits, '0');
  const square = `${String(zone).padStart(2, '0')}${band} ${column}${row}`;
  return digits ? `${square} ${part(easting)} ${part(northing)}` : square;
}

// UTM easting and northing back to latitude and longitude, the inverse of toUtm to well under a millimetre.
// Returns null for a zone outside 1 to 60 or values that are not numbers.
export function fromUtm(zone, hemisphere, easting, northing) {
  if (!Number.isInteger(zone) || zone < 1 || zone > 60 || !Number.isFinite(easting) || !Number.isFinite(northing)) return null;
  const xi = (northing - (hemisphere === 'S' ? 10000000 : 0)) / (k0 * A);
  const eta = (easting - 500000) / (k0 * A);
  let xiPrime = xi;
  let etaPrime = eta;
  beta.forEach((coefficient, index) => {
    const j = 2 * (index + 1);
    xiPrime -= coefficient * Math.sin(j * xi) * Math.cosh(j * eta);
    etaPrime -= coefficient * Math.cos(j * xi) * Math.sinh(j * eta);
  });
  const sinhEta = Math.sinh(etaPrime);
  const cosXi = Math.cos(xiPrime);
  const tauPrime = Math.sin(xiPrime) / Math.sqrt(sinhEta * sinhEta + cosXi * cosXi);
  // Newton's method on the conformal latitude converges in two or three steps.
  let tau = tauPrime;
  for (let step = 0; step < 12; step++) {
    const sigma = Math.sinh(e * Math.atanh(e * tau / Math.sqrt(1 + tau * tau)));
    const guess = tau * Math.sqrt(1 + sigma * sigma) - sigma * Math.sqrt(1 + tau * tau);
    const delta = (tauPrime - guess) / Math.sqrt(1 + guess * guess) * (1 + (1 - e * e) * tau * tau) / ((1 - e * e) * Math.sqrt(1 + tau * tau));
    tau += delta;
    if (Math.abs(delta) < 1e-13) break;
  }
  return {
    lat: Math.atan(tau) / radians,
    lng: wrapLongitude(Math.atan2(sinhEta, cosXi) / radians + (zone - 1) * 6 - 180 + 3)
  };
}

const mgrsPattern = /^(\d{1,2})\s*([C-HJ-NP-X])\s*([A-HJ-NP-Z])\s*([A-HJ-NP-V])\s*(\d*)\s*(\d*)$/;

// An MGRS reference (any precision, spaces optional) to the center of the square it names, with that square's size in
// metres as precision. The 2,000 km cycle of row letters is resolved by the latitude band. Returns { error } when the
// reference is malformed or its square does not fall in its band.
export function fromMgrs(reference) {
  const match = String(reference ?? '').trim().toUpperCase().match(mgrsPattern);
  if (!match) return { error: 'Not an MGRS reference.' };
  const [, zoneText, band, column, row, first, second] = match;
  const zone = Number(zoneText);
  if (zone < 1 || zone > 60) return { error: 'MGRS zones run from 1 to 60.' };
  let eastText = first;
  let northText = second;
  if (!second) {
    if (first.length % 2) return { error: 'MGRS needs the same number of easting and northing digits.' };
    eastText = first.slice(0, first.length / 2);
    northText = first.slice(first.length / 2);
  } else if (first.length !== second.length) {
    return { error: 'MGRS needs the same number of easting and northing digits.' };
  }
  if (eastText.length > 5) return { error: 'MGRS has at most 5 digits each for easting and northing.' };
  const columnIndex = columnLetters[(zone - 1) % 3].indexOf(column);
  if (columnIndex < 0) return { error: `Column letter ${column} is not used in zone ${zone}.` };
  const precision = 10 ** (5 - eastText.length);
  const offset = value => (value ? Number(value) * precision : 0) + precision / 2;
  const easting = (columnIndex + 1) * 100000 + offset(eastText);
  const cycle = (rowLetters.indexOf(row) - (zone % 2 === 0 ? 5 : 0) + 20) % 20 * 100000 + offset(northText);
  const bandIndex = latitudeBands.indexOf(band);
  const south = bandIndex < 10;
  const bandSouth = -80 + bandIndex * 8;
  const bandNorth = band === 'X' ? 84 : bandSouth + 8;
  // Row letters repeat every 2,000 km of northing; only one repeat lands in an 8° band (12° for X).
  for (let block = 0; block < 5; block++) {
    const point = fromUtm(zone, south ? 'S' : 'N', easting, cycle + block * 2000000);
    if (point && point.lat >= bandSouth - 1 && point.lat <= bandNorth + 1) return { ...point, precision };
  }
  return { error: `Square ${column}${row} is not in zone ${zone}${band}.` };
}

// ---------- Open Location Code (plus codes), encoded per the published specification ----------

const plusAlphabet = '23456789CFGHJMPQRVWX';
const plusPairPrecision = 8000; // 20³, the pair section's integer unit
const plusLatPrecision = plusPairPrecision * 5 ** 5;
const plusLngPrecision = plusPairPrecision * 4 ** 5;

// A full plus code, such as 849VCWC8+R9, for the area holding the point. Ten digits name a square about 14 m
// across; each digit past ten splits the area into a 4 × 5 grid (11 digits ≈ 3 m), up to 15. Latitude is clipped
// to the poles and longitude wrapped, and integer arithmetic, as in the reference implementation, keeps cell edges
// exact. Shorter codes (2, 4, 6 or 8 digits) are padded with 0 before the +, as the specification requires.
export function encodePlusCode(lat, lng, length = 10) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return '';
  const digits = Math.min(15, Math.max(2, Math.round(length)));
  if (digits < 10 && digits % 2) return '';
  let latVal = Math.floor(Math.round((lat + 90) * plusLatPrecision * 1e6) / 1e6);
  let lngVal = Math.floor(Math.round((lng + 180) * plusLngPrecision * 1e6) / 1e6);
  latVal = Math.min(Math.max(latVal, 0), 180 * plusLatPrecision - 1);
  lngVal = ((lngVal % (360 * plusLngPrecision)) + 360 * plusLngPrecision) % (360 * plusLngPrecision);
  let code = '';
  for (let index = 0; index < 5; index++) {
    code = plusAlphabet[(latVal % 5) * 4 + lngVal % 4] + code;
    latVal = Math.floor(latVal / 5);
    lngVal = Math.floor(lngVal / 4);
  }
  for (let index = 0; index < 5; index++) {
    code = plusAlphabet[lngVal % 20] + code;
    code = plusAlphabet[latVal % 20] + code;
    latVal = Math.floor(latVal / 20);
    lngVal = Math.floor(lngVal / 20);
  }
  const kept = code.slice(0, digits);
  if (digits < 8) return kept.padEnd(8, '0') + '+';
  return `${kept.slice(0, 8)}+${kept.slice(8)}`;
}

export function formatCoordinate(format, lat, lng) {
  if (format === 'dms') return formatDms(lat, lng);
  if (format === 'mgrs') return toMgrs(lat, lng);
  if (format === 'plus') return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 ? encodePlusCode(lat, lng) : '';
  return formatDecimal(lat, lng);
}

export function formatZoom(zoom) {
  return Number.isFinite(zoom) ? `Z${Number(zoom.toFixed(1))}` : '';
}

// Ground metres covered by one screen pixel on Leaflet's 256-pixel Web Mercator tiles.
export function metersPerPixel(lat, zoom, tileSize = 256) {
  if (!Number.isFinite(lat) || !Number.isFinite(zoom) || Math.abs(lat) >= 90) return NaN;
  return equatorMeters * Math.cos(lat * radians) / (tileSize * 2 ** zoom);
}

// The longest 1, 2 or 5 × 10ⁿ metre bar that fits in maxPixels, with its width in pixels and its label.
export function scaleBar(resolution, maxPixels = 96) {
  if (!(resolution > 0) || !(maxPixels > 0)) return null;
  const limit = resolution * maxPixels;
  const power = 10 ** Math.floor(Math.log10(limit));
  const meters = [5, 2, 1].map(step => step * power).find(value => value <= limit * (1 + 1e-9));
  const label = meters >= 1000 ? `${Number((meters / 1000).toPrecision(12))} km` : `${Number(meters.toPrecision(12))} m`;
  return { meters, pixels: meters / resolution, label };
}
