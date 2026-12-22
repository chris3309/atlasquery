import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatDecimal, formatDms, fromMgrs, fromUtm, toMgrs, toUtm } from '../public/coordinates.js';
import { decodePlusCode, describeLocation, parseLocation, plusCodeProblem, zoomFor } from '../public/goto-location.js';
import { isGotoShortcut } from '../public/goto-box.js';

const close = (actual, expected, tolerance, message) => assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? ''} ${actual} vs ${expected}`);
const arch = { lat: 38.627, lng: -90.199 };

function assertPoint(text, expected, tolerance = 1e-9, kind) {
  const result = parseLocation(text);
  assert.ok(!result.error, `${text}: ${result.error}`);
  close(result.lat, expected.lat, tolerance, `${text} lat`);
  close(result.lng, expected.lng, tolerance, `${text} lng`);
  if (kind) assert.equal(result.kind, kind, text);
  return result;
}

function assertError(text, pattern) {
  const result = parseLocation(text);
  assert.ok(result.error, `${text} should be refused, got ${JSON.stringify(result)}`);
  if (pattern) assert.match(result.error, pattern, text);
}

// Ground distance in metres on a sphere, plenty for checking sub-metre agreement.
function meters(a, b) {
  const radians = Math.PI / 180;
  const x = (b.lng - a.lng) * radians * Math.cos((a.lat + b.lat) / 2 * radians);
  const y = (b.lat - a.lat) * radians;
  return Math.hypot(x, y) * 6371008.8;
}

// A small deterministic generator, so round-trip failures reproduce.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

test('reads decimal degrees with or without commas and hemisphere letters, in either order when lettered', () => {
  for (const text of [
    '38.627, -90.199', '38.627 -90.199', '38.627,-90.199', '38.627; -90.199', ' (38.627, -90.199) ', '+38.627 -90.199',
    '38.627 N 90.199 W', '38.627N, 90.199W', '38.627n 90.199w', 'N 38.627 W 90.199', 'N38.627 W90.199',
    '90.199 W 38.627 N', 'W 90.199, N 38.627', '38.627° N, 90.199° W', '38.627°, -90.199°', '38.627 N, -90.199',
    '38.627 north 90.199 west', '38.627 deg N 90.199 deg W', 'lat 38.627, lon -90.199', 'lng: -90.199 lat: 38.627', '38.627, −90.199'
  ]) assertPoint(text, arch, 1e-12, 'decimal degrees');
  assertPoint('-33.8568, 151.2153', { lat: -33.8568, lng: 151.2153 });
  assertPoint('33.8568 S 151.2153 E', { lat: -33.8568, lng: 151.2153 });
  assertPoint('0, 180', { lat: 0, lng: -180 });
  assertPoint('-90, -180', { lat: -90, lng: -180 });
});

test('reads degrees-minutes-seconds and degrees-decimal-minutes in common forms', () => {
  const dms = { lat: 38 + 37 / 60 + 37.2 / 3600, lng: -(90 + 11 / 60 + 56.4 / 3600) };
  for (const text of [
    `38°37'37.2"N 90°11'56.4"W`, '38°37′37.2″N 90°11′56.4″W', '38°37’37.2”N, 90°11’56.4”W', `38°37'37.2''N 90°11'56.4''W`,
    '38 37 37.2 N 90 11 56.4 W', '38 37 37.2N 90 11 56.4W', 'N 38 37 37.2 W 90 11 56.4', 'N38°37′37.2″ W90°11′56.4″',
    `38º 37' 37.2" N, 90º 11' 56.4" W`, `38°37'37.2" -90°11'56.4"`, '38 37 37.2, -90 11 56.4', '38 37 37.2 -90 11 56.4',
    '38 37 37.2 90 11 56.4 W', '90°11′56.4″W 38°37′37.2″N'
  ]) assertPoint(text, dms, 1e-12, 'degrees, minutes and seconds');
  for (const text of ['38°37.62′N 90°11.94′W', '38 37.62 N 90 11.94 W', 'N38 37.620 W090 11.940', '38 37.62, -90 11.94', '38 37.62 -90 11.94', `38°37.62' -90°11.94'`]) {
    assertPoint(text, arch, 1e-12, 'degrees and decimal minutes');
  }
  assertPoint('38 37 37 90 11 56', { lat: 38 + 37 / 60 + 37 / 3600, lng: 90 + 11 / 60 + 56 / 3600 });
  assertPoint('0°30′S 0°30′W', { lat: -0.5, lng: -0.5 });
  assertPoint('-0 30 0, 0 30 0', { lat: -0.5, lng: 0.5 });
});

test('refuses ambiguous, malformed and out-of-range degrees with a reason', () => {
  assertError('', /Enter coordinates/);
  assertError('38.627', /both a latitude and a longitude/);
  assertError('38 37 37.2', /both a latitude and a longitude/);
  assertError('120, 38', /Latitude 120 is outside/);
  assertError('120, 38', /If longitude came first/);
  assertError('38, 200', /Longitude 200 is outside/);
  assertError('91 N 10 E', /outside −90 to 90/);
  assertError('38.6 N 90.1 N', /Both values are latitudes/);
  assertError('38.6 E 90.1 W', /Both values are longitudes/);
  assertError('-38.6 S, 20 E', /minus sign and “S”/);
  assertError('38 61 0 N 90 0 0 W', /Minutes must be below 60/);
  assertError('38 30 75 N 90 0 0 W', /Seconds must be below 60/);
  assertError('38.5 30 N 90 0 W', /Only the last/);
  assertError('38 -30, 90', /more than two/);
  assertError('38 30″ 10′ N 90 W', /degrees, then minutes, then seconds/);
  assertError('1 2 3', /both a latitude and a longitude/);
  assertError('38.6, -90.1, 12', /more than two/);
  assertError('38.6,, -90.1', /Unexpected/);
  assertError('N S 38.6 90.1', /Two hemisphere letters/);
  assertError('38.6 kilometres', /Couldn't read/);
  assertError('St. Louis', /Couldn't read/);
});

test('round-trips the coordinate display formats', () => {
  const next = random(42);
  for (let index = 0; index < 400; index++) {
    const lat = next() * 180 - 90;
    const lng = next() * 360 - 180;
    const decimal = parseLocation(formatDecimal(lat, lng));
    close(decimal.lat, lat, 5e-6, 'decimal');
    close(decimal.lng, lng, 5e-6, 'decimal');
    const dms = parseLocation(formatDms(lat, lng));
    close(dms.lat, lat, 0.05 / 3600 + 1e-12, `dms ${formatDms(lat, lng)}`);
    close(dms.lng, lng, 0.05 / 3600 + 1e-12, `dms ${formatDms(lat, lng)}`);
    // The display's own text must read back to itself.
    assert.equal(formatDecimal(decimal.lat, decimal.lng), formatDecimal(lat, lng));
    assert.equal(formatDms(dms.lat, dms.lng), formatDms(lat, lng));
  }
});

// The same reference points as test/coordinates.test.mjs.
const references = [
  { name: 'Eiffel Tower', lat: 48.8582, lng: 2.2945, utm: [31, 448251.795, 5411932.678], mgrs: '31U DQ 48251 11932' },
  { name: 'Statue of Liberty', lat: 40.689247, lng: -74.044502, utm: [18, 580735.645, 4504700.381], mgrs: '18T WL 80735 04700' },
  { name: 'Sydney Opera House', lat: -33.856784, lng: 151.215297, utm: [56, 334900.261, 6252290.522], mgrs: '56H LH 34900 52290' },
  { name: 'Christ the Redeemer', lat: -22.951916, lng: -43.210487, utm: [23, 683477.821, 7460685.52], mgrs: '23K PQ 83477 60685' },
  { name: 'McMurdo Station', lat: -77.846323, lng: 166.668235, utm: [58, 539202.677, 1358222.785], mgrs: '58C EU 39202 58222' },
  { name: 'Longyearbyen, Svalbard', lat: 78.2232, lng: 15.6267, utm: [33, 514278.715, 8683355.47], mgrs: '33X WG 14278 83355' },
  { name: 'Bergen, Norway', lat: 60.3913, lng: 5.3221, utm: [32, 297353.933, 6700648.346], mgrs: '32V KN 97353 00648' },
  { name: 'Greenwich', lat: 51.4778, lng: -0.0014, utm: [30, 708220.893, 5707224.828], mgrs: '30U YC 08220 07224' },
  { name: 'Null Island', lat: 0, lng: 0, utm: [31, 166021.443, 0], mgrs: '31N AA 66021 00000' },
  { name: 'Svalbard zone 35 at 83.9° N', lat: 83.9, lng: 30, utm: [35, 535575.68, 9317856.467], mgrs: '35X NP 35575 17856' }
];

for (const { name, lat, lng, utm, mgrs } of references) {
  test(`reads ${name} from UTM and MGRS`, () => {
    const [zone, easting, northing] = utm;
    const hemisphere = lat < 0 ? 'S' : 'N';
    const back = fromUtm(zone, hemisphere, easting, northing);
    close(back.lat, lat, 1e-7, 'fromUtm lat');
    close(back.lng, lng, 1e-7, 'fromUtm lng');
    assertPoint(`${zone} ${lat < 0 ? 'South' : 'North'} ${easting} ${northing}`, { lat, lng }, 1e-7, 'UTM');
    // The 1 m MGRS square's center is within a metre of the point.
    for (const text of [mgrs, mgrs.replaceAll(' ', '').toLowerCase()]) {
      const parsed = parseLocation(text);
      assert.equal(parsed.kind, 'MGRS');
      assert.equal(parsed.precision, 1);
      assert.ok(meters(parsed, { lat, lng }) < 1, `${text} is ${meters(parsed, { lat, lng })} m away`);
      assert.equal(toMgrs(parsed.lat, parsed.lng), mgrs);
    }
  });
}

test('UTM and MGRS round-trip across the grid', () => {
  const next = random(7);
  for (let index = 0; index < 400; index++) {
    const lat = next() * 164 - 80;
    const lng = next() * 360 - 180;
    const utm = toUtm(lat, lng);
    const back = fromUtm(utm.zone, utm.hemisphere, utm.easting, utm.northing);
    close(back.lat, lat, 1e-9, `fromUtm ${lat},${lng}`);
    close(back.lng, lng, 1e-9, `fromUtm ${lat},${lng}`);
    for (const digits of [5, 4, 2, 0]) {
      const reference = toMgrs(lat, lng, digits);
      const parsed = fromMgrs(reference);
      assert.ok(!parsed.error, `${reference}: ${parsed.error}`);
      const size = 10 ** (5 - digits);
      assert.equal(parsed.precision, size);
      // The decoded center lies in the same grid square, measured in the reference's own zone, since a coarse square
      // can reach past its zone's edge where toMgrs would pick the neighbouring zone.
      const center = toUtm(parsed.lat, parsed.lng, utm.zone);
      // A coarse square's center can fall past 80° S, outside UTM; its own band check already placed it.
      if (!center) continue;
      assert.equal(Math.floor(center.easting / size), Math.floor(utm.easting / size), `${reference} easting`);
      assert.equal(Math.floor(center.northing / size), Math.floor(utm.northing / size), `${reference} northing`);
      if (digits === 5) assert.ok(meters(parsed, { lat, lng }) < 1);
    }
  }
});

test('reads UTM with a band or a hemisphere and refuses the band-or-south ambiguity', () => {
  const stLouis = fromUtm(15, 'N', 739271, 4279540);
  assertPoint('15N 739271 4279540', stLouis, 1e-12, 'UTM');
  assertPoint('15 North 739271 4279540', stLouis, 1e-12);
  assertPoint('UTM zone 15 north 739271mE 4279540mN', stLouis, 1e-12);
  assertPoint('15S 739271 6279540', fromUtm(15, 'S', 739271, 6279540), 1e-12);
  assertPoint('15 South 739271 4279540', fromUtm(15, 'S', 739271, 4279540), 1e-12);
  assertPoint('31U 448251.795 5411932.678', references[0], 1e-7);
  assertError('15S 739271 4279540', /band S or the southern hemisphere/);
  assertError('15T 739271 4279540', /not in latitude band T/);
  assertError('61N 500000 4000000', /zones run from 1 to 60/);
  assertError('15N 950000 4279540', /easting/);
  assertError('15 739271 4279540', /needs a zone with a hemisphere or band/);
});

test('refuses malformed MGRS with a reason', () => {
  assertError('31U DQ 123', /same number of easting and northing digits/);
  assertError('31U DQ 123 4567', /same number of easting and northing digits/);
  assertError('31U DQ 123456 123456', /at most 5 digits/);
  assertError('31N DQ 48251 11932', /not in zone 31N/);
  assertError('31U JQ 48251 11932', /Column letter J is not used in zone 31/);
  assertError('61U DQ 1 1', /zones run from 1 to 60/);
  assertError('Z AH 12345 12345', /UPS/);
});

test('decodes full plus codes to their published areas', () => {
  // [code, length, south, west, north, east], checked against the spec's digit place values.
  const vectors = [
    ['7FG49Q00+', 6, 20.35, 2.75, 20.4, 2.8],
    ['7FG49QCJ+2V', 10, 20.37, 2.782125, 20.370125, 2.78225],
    ['7FG49QCJ+2VX', 11, 20.3701, 2.78221875, 20.370125, 2.78225],
    ['7FG49QCJ+2VXGJ', 13, 20.370113, 2.782234375, 20.370114, 2.782236328125],
    ['8FVC2222+22', 10, 47, 8, 47.000125, 8.000125],
    ['4VCPPQGP+Q9', 10, -41.273125, 174.785875, -41.273, 174.786],
    ['62G20000+', 4, 0, -180, 1, -179],
    ['22220000+', 4, -90, -180, -89, -179],
    ['22222222+22', 10, -90, -180, -89.999875, -179.999875],
    ['6VGX0000+', 4, 0, 179, 1, 180],
    ['6FH32222+222', 11, 1, 1, 1.000025, 1.00003125],
    ['CFX30000+', 4, 89, 1, 90, 2],
    ['CFX3X2X2+X2', 10, 89.999875, 1, 90, 1.000125]
  ];
  for (const [code, length, south, west, north, east] of vectors) {
    const area = decodePlusCode(code);
    assert.equal(area.length, length, code);
    close(area.south, south, 1e-10, `${code} south`);
    close(area.west, west, 1e-10, `${code} west`);
    close(area.north, north, 1e-10, `${code} north`);
    close(area.east, east, 1e-10, `${code} east`);
  }
  const top = decodePlusCode('CFX3X2X2+X2');
  assert.ok(top.lat <= 90);
  const tower = assertPoint('8FW4V75V+8Q', { lat: 48.8583125, lng: 2.2944375 }, 1e-9, 'plus code');
  assert.ok(tower.precision < 15);
  assertPoint('849vcwc8+r9 Mountain View, CA', { lat: 37.4220625, lng: -122.0840625 }, 1e-9);
  // Codes longer than 15 digits are cut to 15.
  assert.equal(decodePlusCode('7FG49QCJ+2VXGJ2222').length, 15);
});

test('refuses short and invalid plus codes with a reason', () => {
  assert.equal(plusCodeProblem('8FVC2222+22'), '');
  assert.match(plusCodeProblem('2222+22'), /Short plus codes/);
  assertError('CWC8+R9 Mountain View', /Short plus codes need a nearby town/);
  assertError('8FVC2222+2', /two characters after/);
  assertError('8FVC0000+22', /padding/);
  assertError('8FV0C222+', /padding/);
  assertError('0FVC2222+22', /padding/);
  assertError('8FVC000+', /not a valid plus code/);
  assertError('WC2345G6+H6', /outside the globe/);
  assertError('8FVC2222+2A', /“A” is not used/);
  assertError('8FVC22+22+', /exactly one \+/);
});

test('reads Google Maps, OpenStreetMap and geo: links', () => {
  assert.deepEqual(parseLocation('https://www.google.com/maps/@38.627,-90.199,15z'), { lat: 38.627, lng: -90.199, kind: 'Google Maps link', precision: 1, zoom: 15 });
  assertPoint('https://www.google.com/maps/@38.627,-90.199,1500m/data=!3m1!1e3', arch, 0, 'Google Maps link');
  const place = parseLocation('https://www.google.com/maps/place/Gateway+Arch/@38.6246,-90.1848,17z/data=!3m1!4b1!4m6!3m5!1s0x87d8b3:0x1!8m2!3d38.624691!4d-90.184776!16s');
  assert.deepEqual(place, { lat: 38.624691, lng: -90.184776, kind: 'Google Maps link', precision: 1, zoom: 17 });
  assertPoint('https://www.google.com/maps/search/?api=1&query=38.627,-90.199', arch, 0, 'Google Maps link');
  assertPoint('https://maps.google.com/?q=38.627,-90.199&z=12', arch, 0);
  assertPoint('https://www.google.co.uk/maps/search/38.627,+-90.199', arch, 0, 'Google Maps link');
  assertPoint('Look here: https://www.google.com/maps/@38.627,-90.199,15z thanks', arch, 0);
  assert.deepEqual(parseLocation('https://www.openstreetmap.org/#map=15/38.627/-90.199'), { lat: 38.627, lng: -90.199, kind: 'OpenStreetMap link', precision: 1, zoom: 15 });
  assert.deepEqual(parseLocation('https://www.openstreetmap.org/?mlat=38.62&mlon=-90.19#map=12/38.6/-90.1'), { lat: 38.62, lng: -90.19, kind: 'OpenStreetMap link', precision: 1, zoom: 12 });
  assertPoint('openstreetmap.org/#map=15/38.627/-90.199&layers=C', arch, 0, 'OpenStreetMap link');
  assertPoint('https://osm.org/go/?mlat=38.627&mlon=-90.199', arch, 0, 'OpenStreetMap link');
  assert.deepEqual(parseLocation('geo:38.627,-90.199?z=14'), { lat: 38.627, lng: -90.199, kind: 'geo: link', precision: 1, zoom: 14 });
  assertPoint('geo:38.627,-90.199,120;u=35', arch, 0, 'geo: link');
});

test('reads the pin in a geo: link’s q, as Android shares it, instead of the 0,0 placeholder', () => {
  assert.deepEqual(parseLocation('geo:0,0?q=38.627,-90.199(Gateway Arch)'), { lat: 38.627, lng: -90.199, kind: 'geo: link', precision: 1 });
  assertPoint('geo:0,0?q=38.627,-90.199', arch, 0, 'geo: link');
  assertPoint('geo:0,0?q=38.627%2C%20-90.199%28Gateway%20Arch%29', arch, 0, 'geo: link');
  assertPoint('geo:0,0?q=38.627,-90.199(Arch & grounds)', arch, 0, 'geo: link');
  assert.deepEqual(parseLocation('geo:38.6,-90.2?z=16&q=38.627,-90.199(Arch)'), { lat: 38.627, lng: -90.199, kind: 'geo: link', precision: 1, zoom: 16 });
  assertError('geo:0,0?q=38.627,-190.199', /longitude -190.199 is outside/);
  // A place name to search for has no coordinates, so it is refused rather than sent to 0° N 0° E.
  assertError('geo:0,0?q=Gateway+Arch,+St.+Louis', /names a place/);
  // A real view with a search term still opens the view.
  assertPoint('geo:38.627,-90.199?q=coffee', arch, 0, 'geo: link');
  assert.deepEqual(parseLocation('geo:0,0'), { lat: 0, lng: 0, kind: 'geo: link', precision: 1 });
});

test('refuses links without usable coordinates', () => {
  assertError('https://maps.app.goo.gl/AbC123', /Short links/);
  assertError('https://goo.gl/maps/AbC123', /Short links/);
  assertError('https://www.google.com/maps/place/Gateway+Arch', /no coordinates/);
  assertError('https://www.openstreetmap.org/#map=15/98.6/-90.199', /latitude 98.6 is outside/);
  assertError('https://www.openstreetmap.org/?mlat=38&mlon=190', /longitude 190 is outside/);
  assertError('geo:somewhere', /no coordinates/);
});

test('picks a zoom from the link or from the precision of the text', () => {
  assert.equal(zoomFor(parseLocation('https://www.openstreetmap.org/#map=7/38.627/-90.199')), 7);
  const zooms = ['38.62700, -90.19900', '38.627, -90.199', '38.63, -90.20', '38.6, -90.2', '39, -90'].map(text => zoomFor(parseLocation(text)));
  assert.equal(zooms[0], 18);
  for (let index = 1; index < zooms.length; index++) assert.ok(zooms[index] <= zooms[index - 1], `${zooms}`);
  assert.ok(zooms[4] < zooms[3] && zooms[3] < zooms[2] && zooms[2] < zooms[1], `${zooms}`);
  assert.ok(zooms[4] >= 3);
  assert.ok(zoomFor(parseLocation('31U DQ')) < zoomFor(parseLocation('31U DQ 48 11')));
  assert.equal(zoomFor(parseLocation('8FVC2222+22')), 18);
});

test('describes how the text was read', () => {
  assert.equal(describeLocation(parseLocation('31U DQ 48251 11932')), 'MGRS · 48.85820, 2.29450');
  assert.equal(describeLocation(parseLocation('38.627 N 90.199 W')), 'Decimal degrees · 38.62700, -90.19900');
});

test('the G shortcut works only when nothing that takes typing has focus', () => {
  const body = { tagName: 'BODY' };
  assert.equal(isGotoShortcut({ key: 'g' }, body), true);
  assert.equal(isGotoShortcut({ key: 'g' }, null), true);
  assert.equal(isGotoShortcut({ key: 'g' }, { tagName: 'BUTTON' }), true);
  assert.equal(isGotoShortcut({ key: 'g' }, { tagName: 'INPUT' }), false);
  assert.equal(isGotoShortcut({ key: 'g' }, { tagName: 'textarea' }), false);
  assert.equal(isGotoShortcut({ key: 'g' }, { tagName: 'SELECT' }), false);
  assert.equal(isGotoShortcut({ key: 'g' }, { tagName: 'DIV', isContentEditable: true }), false);
  assert.equal(isGotoShortcut({ key: 'g', ctrlKey: true }, body), false);
  assert.equal(isGotoShortcut({ key: 'g', metaKey: true }, body), false);
  assert.equal(isGotoShortcut({ key: 'G', shiftKey: true }, body), false);
  assert.equal(isGotoShortcut({ key: 'g', repeat: true }, body), false);
  assert.equal(isGotoShortcut({ key: 'h' }, body), false);
});

test('reads the Street View links that result popups make', async () => {
  const { placeLinks } = await import('../public/place-links.js');
  const streetView = placeLinks(38.8106, -90.6998).find(link => link.label === 'Street View');
  const point = parseLocation(streetView.href);
  assert.equal(point.lat, 38.8106);
  assert.equal(point.lng, -90.6998);
  assert.equal(point.kind, 'Google Maps link');
});
