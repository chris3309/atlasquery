// Reads a pasted location for the map's Go to box: decimal degrees, degrees-minutes-seconds and degrees-decimal-minutes,
// MGRS, UTM, full Open Location Codes (plus codes), Google Maps, OpenStreetMap and geo: links. Pure, so it runs in Node.
// parseLocation returns { lat, lng, kind, precision, zoom? } on success, with precision in metres, or { error } with a
// short reason. It refuses rather than guesses when the text could name two different places.

import { formatDecimal, fromMgrs, fromUtm, wrapLongitude } from './coordinates.js';

const metersPerDegree = 111320;
const radians = Math.PI / 180;

// Wraps only longitudes outside [-180, 180), so a typed -90.199 stays exactly -90.199.
function wrap(lng) {
  return lng >= -180 && lng < 180 ? lng : wrapLongitude(lng);
}

// ---------- Open Location Code (plus codes), decoded per the published specification ----------

const plusAlphabet = '23456789CFGHJMPQRVWX';
const pairLength = 10;
const maxDigits = 15;
const pairPrecision = 8000; // 20³, the pair section's integer unit
const finalLatPrecision = pairPrecision * 5 ** 5;
const finalLngPrecision = pairPrecision * 4 ** 5;

// Why a code is not a valid full plus code, or '' when it is. Short codes need a reference place, so they are refused.
export function plusCodeProblem(code) {
  const text = String(code ?? '').toUpperCase();
  const separator = text.indexOf('+');
  if (separator < 0 || separator !== text.lastIndexOf('+')) return 'A plus code has exactly one + sign.';
  if (separator % 2 || separator > 8) return 'This is not a valid plus code.';
  if (separator < 8) return 'Short plus codes need a nearby town. Paste the full code, with 8 characters before the +.';
  if (text.length - separator - 1 === 1) return 'A plus code needs at least two characters after the +.';
  if (text.includes('0')) {
    const padding = text.match(/0+/g);
    if (text[0] === '0' || padding.length > 1 || padding[0].length % 2 || padding[0].length > 6 || !text.endsWith('+')) return 'This plus code has misplaced 0 padding.';
  }
  for (const char of text.replace('+', '').replace(/0+/, '')) {
    if (!plusAlphabet.includes(char)) return `“${char}” is not used in plus codes.`;
  }
  if (plusAlphabet.indexOf(text[0]) * 20 >= 180 || plusAlphabet.indexOf(text[1]) * 20 >= 360) return 'This plus code is outside the globe.';
  return '';
}

// A full plus code to its area: the south-west corner, the north-east corner, and the center the map moves to.
// Integer arithmetic, as in the reference implementation, keeps the corners exact.
export function decodePlusCode(code) {
  const problem = plusCodeProblem(code);
  if (problem) return { error: problem };
  const digits = String(code).toUpperCase().replace('+', '').replace(/0+$/, '').slice(0, maxDigits);
  let normalLat = -90 * pairPrecision;
  let normalLng = -180 * pairPrecision;
  let place = 20 ** 4;
  const pairs = Math.min(digits.length, pairLength);
  for (let index = 0; index < pairs; index += 2) {
    normalLat += plusAlphabet.indexOf(digits[index]) * place;
    normalLng += plusAlphabet.indexOf(digits[index + 1]) * place;
    if (index < pairs - 2) place /= 20;
  }
  let latSize = place / pairPrecision;
  let lngSize = place / pairPrecision;
  let gridLat = 0;
  let gridLng = 0;
  if (digits.length > pairLength) {
    let rowPlace = 5 ** 4;
    let columnPlace = 4 ** 4;
    for (let index = pairLength; index < digits.length; index++) {
      const value = plusAlphabet.indexOf(digits[index]);
      gridLat += Math.floor(value / 4) * rowPlace;
      gridLng += value % 4 * columnPlace;
      if (index < digits.length - 1) {
        rowPlace /= 5;
        columnPlace /= 4;
      }
    }
    latSize = rowPlace / finalLatPrecision;
    lngSize = columnPlace / finalLngPrecision;
  }
  const south = normalLat / pairPrecision + gridLat / finalLatPrecision;
  const west = normalLng / pairPrecision + gridLng / finalLngPrecision;
  return {
    south,
    west,
    north: south + latSize,
    east: west + lngSize,
    length: digits.length,
    lat: Math.min(south + latSize / 2, 90),
    lng: Math.min(west + lngSize / 2, 180)
  };
}

// ---------- Degrees in decimal, DMS and DDM forms ----------

const unitOrder = { '°': 0, '′': 1, '″': 2 };

function normalizeSymbols(text) {
  return text
    .replace(/[−‒–—﹣－]/g, '-')
    .replace(/[     ]/g, ' ')
    .replace(/[º˚∘]/g, '°')
    .replace(/''|′′|’’|‘‘/g, '″')
    .replace(/["”“ʺ〃]/g, '″')
    .replace(/['’‘ʹ`´]/g, '′')
    .toUpperCase()
    .replace(/DEG(?:REES?|S)?(?![A-Z])/g, '°')
    .replace(/NORTH/g, 'N')
    .replace(/SOUTH/g, 'S')
    .replace(/EAST/g, 'E')
    .replace(/WEST/g, 'W');
}

const tokenPattern = /\s*(?:([+-]?)(\d+(?:\.\d*)?|\.\d+)|([°′″])|([NSEW])|([,;/])|(\S))/y;

function tokenize(text) {
  const tokens = [];
  tokenPattern.lastIndex = 0;
  while (tokenPattern.lastIndex < text.length) {
    const start = tokenPattern.lastIndex;
    const match = tokenPattern.exec(text);
    if (!match) break;
    if (match[0].trim() === '') break;
    const [, sign, number, unit, hemisphere, separator, other] = match;
    if (number != null) {
      const decimals = number.includes('.') ? number.length - number.indexOf('.') - 1 : 0;
      tokens.push({ type: 'number', sign, value: Number(number), decimals, at: start });
    } else if (unit) tokens.push({ type: 'unit', unit: unitOrder[unit] });
    else if (hemisphere) tokens.push({ type: 'hemisphere', letter: hemisphere });
    else if (separator) tokens.push({ type: 'separator', text: separator });
    else return { error: `Couldn't read “${other}”. Enter coordinates, a grid reference, a plus code or a map link.` };
  }
  return { tokens };
}

// Splits tokens into one or two coordinates. A hemisphere letter after numbers ends a coordinate and one before them
// starts it, a comma separates, a signed number or a new ° starts the next, and three numbers fill one.
function groupCoordinates(tokens) {
  const coordinates = [];
  let current = { hemisphere: '', numbers: [] };
  let closedBySeparator = false;
  const close = () => {
    coordinates.push(current);
    current = { hemisphere: '', numbers: [] };
  };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.type === 'separator') {
      if (current.numbers.length) {
        close();
      } else if (current.hemisphere || !coordinates.length || closedBySeparator) {
        return { error: `Unexpected “${token.text}”.` };
      }
      closedBySeparator = true;
      continue;
    }
    closedBySeparator = false;
    if (token.type === 'hemisphere') {
      if (current.numbers.length && !current.hemisphere) {
        current.hemisphere = token.letter;
        close();
      } else if (current.numbers.length) {
        close();
        current.hemisphere = token.letter;
      } else if (!current.hemisphere) {
        current.hemisphere = token.letter;
      } else {
        return { error: 'Two hemisphere letters in a row.' };
      }
    } else if (token.type === 'unit') {
      const last = current.numbers[current.numbers.length - 1];
      if (!last || last.unit != null) return { error: 'A °, ′ or ″ mark needs a number before it.' };
      last.unit = token.unit;
    } else {
      const startsDegrees = tokens[index + 1]?.type === 'unit' && tokens[index + 1].unit === 0;
      if (current.numbers.length && (token.sign || startsDegrees || current.numbers.length === 3)) close();
      current.numbers.push({ ...token });
    }
  }
  if (current.numbers.length) close();
  else if (current.hemisphere) return { error: `“${current.hemisphere}” needs a number with it.` };
  if (coordinates.length === 1) {
    // Bare numbers with no marks or letters: 2, 4 or 6 values split evenly into latitude and longitude.
    const [only] = coordinates;
    const plain = !only.hemisphere && only.numbers.every(number => number.unit == null);
    const count = only.numbers.length;
    if (plain && count % 2 === 0) {
      return { coordinates: [{ hemisphere: '', numbers: only.numbers.slice(0, count / 2) }, { hemisphere: '', numbers: only.numbers.slice(count / 2) }] };
    }
    return { error: 'Enter both a latitude and a longitude.' };
  }
  if (coordinates.length > 2) return { error: 'Found more than two coordinates.' };
  return { coordinates };
}

// One coordinate's numbers to signed degrees, with the size of its last digit in degrees.
function angleOf({ hemisphere, numbers }) {
  let previous = -1;
  const parts = [0, 0, 0];
  let lastUnit = 0;
  let lastDecimals = 0;
  for (const [position, number] of numbers.entries()) {
    if (position > 0 && number.sign) return { error: 'Only the degrees can have a sign.' };
    const unit = number.unit ?? previous + 1;
    if (unit <= previous || unit > 2) return { error: 'Write degrees, then minutes, then seconds.' };
    if (position < numbers.length - 1 && number.decimals) return { error: 'Only the last of degrees, minutes and seconds can have decimals.' };
    if (unit > 0 && number.value >= 60) return { error: `${unit === 1 ? 'Minutes' : 'Seconds'} must be below 60.` };
    parts[unit] = number.value;
    previous = unit;
    lastUnit = unit;
    lastDecimals = number.decimals;
  }
  const sign = numbers[0].sign;
  if (sign === '-' && hemisphere) return { error: `A minus sign and “${hemisphere}” together are ambiguous.` };
  const magnitude = parts[0] + parts[1] / 60 + parts[2] / 3600;
  const negative = sign === '-' || hemisphere === 'S' || hemisphere === 'W';
  return {
    value: negative ? -magnitude : magnitude,
    step: 10 ** -lastDecimals / [1, 60, 3600][lastUnit],
    kind: numbers.length === 1 && lastUnit === 0 ? 'decimal degrees' : lastUnit === 2 ? 'degrees, minutes and seconds' : 'degrees and decimal minutes',
    axis: hemisphere ? (hemisphere === 'N' || hemisphere === 'S' ? 'lat' : 'lng') : ''
  };
}

const kindRank = ['decimal degrees', 'degrees and decimal minutes', 'degrees, minutes and seconds'];

function parseDegrees(input) {
  let text = normalizeSymbols(input.trim().replace(/^\((.*)\)$/s, '$1'));
  // Labels such as "lat 38.6, lon -90.2" are allowed and tell which value is which.
  const latLabel = text.search(/\bLAT(?:ITUDE)?\b/);
  const lngLabel = text.search(/\bL(?:ON|NG|ONG|ONGITUDE)\b/);
  const lngFirst = latLabel >= 0 && lngLabel >= 0 && lngLabel < latLabel;
  text = text.replace(/\b(?:LAT(?:ITUDE)?|L(?:ON|NG|ONG|ONGITUDE))\b\s*[:=]?/g, ' ');
  const tokenized = tokenize(text);
  if (tokenized.error) return tokenized;
  if (!tokenized.tokens.some(token => token.type === 'number')) return { error: 'Enter coordinates, a grid reference, a plus code or a map link.' };
  const grouped = groupCoordinates(tokenized.tokens);
  if (grouped.error) return grouped;
  const angles = [];
  for (const coordinate of grouped.coordinates) {
    const angle = angleOf(coordinate);
    if (angle.error) return angle;
    angles.push(angle);
  }
  const [first, second] = angles;
  if (first.axis && first.axis === second.axis) return { error: first.axis === 'lat' ? 'Both values are latitudes (N or S).' : 'Both values are longitudes (E or W).' };
  if (!first.axis && !second.axis) {
    first.axis = lngFirst ? 'lng' : 'lat';
    second.axis = lngFirst ? 'lat' : 'lng';
  } else {
    first.axis ||= second.axis === 'lat' ? 'lng' : 'lat';
    second.axis ||= first.axis === 'lat' ? 'lng' : 'lat';
  }
  const lat = first.axis === 'lat' ? first : second;
  const lng = first.axis === 'lat' ? second : first;
  if (Math.abs(lat.value) > 90) {
    const lettered = grouped.coordinates.some(coordinate => coordinate.hemisphere);
    const hint = !lettered && Math.abs(lng.value) <= 90 ? ' If longitude came first, add N/S and E/W.' : '';
    return { error: `Latitude ${trimNumber(lat.value)} is outside −90 to 90.${hint}` };
  }
  if (Math.abs(lng.value) > 180) return { error: `Longitude ${trimNumber(lng.value)} is outside −180 to 180.` };
  const kind = kindRank[Math.max(kindRank.indexOf(first.kind), kindRank.indexOf(second.kind))];
  const precision = Math.max(lat.step * metersPerDegree, lng.step * metersPerDegree * Math.cos(lat.value * radians));
  return { lat: lat.value, lng: wrap(lng.value), kind, precision };
}

function trimNumber(value) {
  return String(Number(value.toFixed(6))).replace('-', '−');
}

// ---------- UTM ----------

const utmPattern = /^(?:UTM\s*)?(?:ZONE\s*)?(\d{1,2})\s*(NORTH|SOUTH|[C-HJ-NP-X])\s*,?\s*(\d{6}(?:\.\d+)?)\s*M?\s*E?\s*,?\s*(\d{1,8}(?:\.\d+)?)\s*M?\s*N?$/;

function parseUtm(match) {
  const zone = Number(match[1]);
  const letter = match[2];
  const easting = Number(match[3]);
  const northing = Number(match[4]);
  if (zone < 1 || zone > 60) return { error: 'UTM zones run from 1 to 60.' };
  if (easting < 100000 || easting > 900000) return { error: 'A UTM easting runs from about 100000 to 900000 metres.' };
  if (northing > 10000000) return { error: 'A UTM northing is at most 10000000 metres.' };
  const decimals = match[3].includes('.') || match[4].includes('.') ? 0.1 : 1;
  const result = point => ({ ...point, kind: 'UTM', precision: decimals });
  const within = (point, band) => point && Math.abs(point.lat - bandMiddle(band)) <= bandHalf(band) + 0.5;
  if (letter === 'NORTH' || letter === 'N') return checkUtm(result(fromUtm(zone, 'N', easting, northing)));
  if (letter === 'SOUTH') return checkUtm(result(fromUtm(zone, 'S', easting, northing)));
  const south = letter < 'N';
  const banded = fromUtm(zone, south ? 'S' : 'N', easting, northing);
  if (letter === 'S') {
    // "S" is both latitude band S (32° to 40° N) and the southern hemisphere.
    const hemisphere = fromUtm(zone, 'S', easting, northing);
    const bandFits = within(banded, 'S');
    const hemisphereFits = hemisphere.lat >= -80 && hemisphere.lat <= 0;
    if (bandFits && hemisphereFits) return { error: `“${zone}S” could mean latitude band S or the southern hemisphere. Write ${zone} North or ${zone} South.` };
    return checkUtm(result(bandFits ? banded : hemisphere));
  }
  if (!within(banded, letter)) return { error: `Northing ${match[4]} is not in latitude band ${letter}.` };
  return checkUtm(result(banded));
}

function bandMiddle(band) {
  const south = -80 + 'CDEFGHJKLMNPQRSTUVWX'.indexOf(band) * 8;
  return band === 'X' ? 78 : south + 4;
}

function bandHalf(band) {
  return band === 'X' ? 6 : 4;
}

function checkUtm(point) {
  if (!point || !(point.lat >= -80.5 && point.lat <= 84.5)) return { error: 'UTM covers 80° S to 84° N; this northing is outside it.' };
  return point;
}

// ---------- Links ----------

const number = '([-+]?\\d+(?:\\.\\d+)?)';
const pairPattern = new RegExp(`^\\s*${number}\\s*,\\s*${number}\\s*$`);

function linkKind(host) {
  if (/(^|\.)google\.[a-z.]+$/.test(host)) return 'Google Maps link';
  if (/(^|\.)(openstreetmap\.org|osm\.org)$/.test(host)) return 'OpenStreetMap link';
  return 'map link';
}

function zoomFrom(value) {
  const zoom = Number(value);
  return Number.isFinite(zoom) && zoom > 0 ? Math.min(Math.max(Math.round(zoom), 2), 19) : undefined;
}

function linkPoint(lat, lng, kind, zoom) {
  const latitude = Number(lat);
  const longitude = Number(lng);
  if (!(Math.abs(latitude) <= 90)) return { error: `The link's latitude ${lat} is outside −90 to 90.` };
  if (!(Math.abs(longitude) <= 180)) return { error: `The link's longitude ${lng} is outside −180 to 180.` };
  const point = { lat: latitude, lng: wrap(longitude), kind, precision: 1 };
  if (zoom != null) point.zoom = zoom;
  return point;
}

// Android's form geo:0,0?q=lat,lng(label) puts the pin in q and leaves 0,0 as a placeholder, and
// geo:0,0?q=some+address names a place to search for. The q pin beats the view, as a marker does in links.
// A label with a bare & is cut short by the query split, so its closing bracket may be missing.
const geoPinPattern = new RegExp(`^${number}\\s*,\\s*${number}\\s*(?:\\(.*)?$`, 's');

function parseGeoUri(text) {
  const match = text.match(/^geo:\s*([-+]?\d+(?:\.\d+)?)\s*,\s*([-+]?\d+(?:\.\d+)?)(?:\s*,\s*[-+]?\d+(?:\.\d+)?)?([;?].*)?$/i);
  if (!match) return { error: 'This geo: link has no coordinates.' };
  const params = new URLSearchParams(match[3]?.includes('?') ? match[3].slice(match[3].indexOf('?') + 1) : '');
  const zoom = zoomFrom(params.get('z'));
  const search = params.get('q')?.trim();
  const pin = search?.match(geoPinPattern);
  if (pin) return linkPoint(pin[1], pin[2], 'geo: link', zoom);
  if (search && Number(match[1]) === 0 && Number(match[2]) === 0) {
    return { error: 'This geo: link names a place instead of giving coordinates. Open it in a map app first.' };
  }
  return linkPoint(match[1], match[2], 'geo: link', zoom);
}

function parseLink(text) {
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { error: "That link couldn't be read." };
  }
  const host = url.hostname.toLowerCase();
  if (/(^|\.)(goo\.gl|g\.co)$/.test(host) || host === 'maps.app.goo.gl') return { error: 'Short links have to be opened first. Open it, then paste the full address from the browser.' };
  const kind = linkKind(host);
  let path = url.pathname;
  try { path = decodeURIComponent(url.pathname); } catch {}
  const params = url.searchParams;
  const hash = url.hash.replace(/^#/, '');
  const hashParams = new URLSearchParams(hash);
  const mapView = (hashParams.get('map') ?? '').split('/');
  const viewZoom = mapView.length === 3 ? zoomFrom(mapView[0]) : undefined;
  // A marker beats the view: OpenStreetMap's mlat/mlon, then a Google place's !3d…!4d… pin.
  if (params.has('mlat') && params.has('mlon')) return linkPoint(params.get('mlat'), params.get('mlon'), kind, viewZoom ?? zoomFrom(params.get('zoom')));
  const place = `${path}${url.search}`.match(new RegExp(`!3d${number}!4d${number}`));
  const at = path.match(new RegExp(`@${number},${number}(?:,(\\d+(?:\\.\\d+)?)z)?`));
  if (place) return linkPoint(place[1], place[2], kind, zoomFrom(at?.[3]));
  if (mapView.length === 3) return linkPoint(mapView[1], mapView[2], kind, viewZoom);
  if (at) return linkPoint(at[1], at[2], kind, zoomFrom(at[3]));
  // viewpoint is where a Street View link (map_action=pano) stands, as in the result popups' own links.
  for (const key of ['q', 'query', 'll', 'center', 'viewpoint', 'destination', 'sll']) {
    const value = params.get(key)?.replace(/^loc:\s*/i, '');
    const pair = value?.match(pairPattern);
    if (pair) return linkPoint(pair[1], pair[2], kind, zoomFrom(params.get('z') ?? params.get('zoom')));
  }
  if (params.has('lat') && (params.has('lon') || params.has('lng'))) return linkPoint(params.get('lat'), params.get('lon') ?? params.get('lng'), kind, zoomFrom(params.get('zoom') ?? params.get('z')));
  const searched = path.match(new RegExp(`/(?:search|place|dir)/${number},\\s*\\+?${number}`));
  if (searched) return linkPoint(searched[1], searched[2], kind);
  return { error: 'This link has no coordinates in it. Links that name a place need to be opened first.' };
}

// ---------- Entry point ----------

const plusPattern = /^([0-9A-Z]+\+[0-9A-Z+]*)(?:[\s,]+.*)?$/is;

export function parseLocation(input) {
  const text = String(input ?? '').trim();
  if (!text) return { error: 'Enter coordinates, a grid reference, a plus code or a map link.' };
  if (text.length > 2000) return { error: 'That is too long to be a location.' };
  if (/^geo:/i.test(text)) return parseGeoUri(text);
  const link = text.match(/(?:https?:\/\/|www\.)\S+/i) ?? text.match(/^(?:[a-z0-9-]+\.)*(?:google\.[a-z.]+|openstreetmap\.org|osm\.org)\/\S*/i);
  if (link) return parseLink(link[0]);
  const plus = text.match(plusPattern);
  if (plus) {
    const area = decodePlusCode(plus[1]);
    if (area.error) return area;
    return { lat: area.lat, lng: wrap(area.lng), kind: 'plus code', precision: (area.north - area.south) * metersPerDegree };
  }
  const upper = text.toUpperCase();
  if (/^[ABYZ]\s*[A-Z]{2}\s*\d/.test(upper)) return { error: 'Polar UPS grid references are not supported.' };
  if (/^\d{1,2}\s*[C-HJ-NP-X]\s*[A-Z]\s*[A-Z](?:\s*\d|$)/.test(upper)) {
    const result = fromMgrs(upper);
    return result.error ? result : { ...result, kind: 'MGRS' };
  }
  const utm = upper.match(utmPattern);
  if (utm) return parseUtm(utm);
  if (/^(?:UTM|ZONE)\b/.test(upper) || /^\d{1,2}\s+\d{6}(?:\.\d+)?\s+\d{5,8}(?:\.\d+)?$/.test(upper)) {
    return { error: 'UTM needs a zone with a hemisphere or band, then easting and northing, like 15N 739271 4279540.' };
  }
  return parseDegrees(text);
}

// The zoom to show a parsed location: the link's own zoom, or enough to see the area its precision covers.
export function zoomFor(result, { min = 3, max = 18 } = {}) {
  if (Number.isFinite(result.zoom)) return result.zoom;
  const size = Math.max(result.precision || 1, 1);
  const zoom = Math.floor(Math.log2(156543.03 * Math.cos(result.lat * radians) * 256 / size));
  return Math.min(Math.max(Number.isFinite(zoom) ? zoom : max, min), max);
}

// One line saying how the text was read, for the box's status line and the toast after moving.
export function describeLocation(result) {
  return `${result.kind[0].toUpperCase()}${result.kind.slice(1)} · ${formatDecimal(result.lat, result.lng)}`;
}
