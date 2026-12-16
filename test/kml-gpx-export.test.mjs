import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanText, formatDegrees, kmlGeometry, orderedFeatures, representativePoint, resultsToGpx, resultsToKml, xmlText } from '../public/kml-gpx-export.js';

const options = {
  name: item => item.tags?.name || `Unnamed ${item.type}`,
  tag: item => item.tags?.amenity ? `amenity=${item.tags.amenity}` : '—'
};

const feature = (key, geometry) => ({ type: 'Feature', id: key, properties: {}, geometry });
const point = (lon, lat) => ({ type: 'Point', coordinates: [lon, lat] });
const square = (x0, y0, size) => [[x0, y0], [x0 + size, y0], [x0 + size, y0 + size], [x0, y0 + size], [x0, y0]];

// Reverses one level of XML escaping, as an XML parser would.
const unescapeXml = text => text.replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[name]);

test('escapes &, <, > and quotes and strips characters XML cannot hold', () => {
  assert.equal(xmlText(`Bean & "Leaf" <b>'s</b>`), 'Bean &amp; &quot;Leaf&quot; &lt;b&gt;&apos;s&lt;/b&gt;');
  assert.equal(xmlText('a\u0000b\u0007c\u000Bd\u001Fe￾f'), 'abcdef');
  assert.equal(xmlText('tab\tnew\nline\r'), 'tab\tnew\nline\r', 'tab, newline and carriage return are kept');
  assert.equal(cleanText('lone \uD800 half \uDC00 pair 😀'), 'lone  half  pair 😀', 'unpaired surrogates go, emoji stay');
  assert.equal(xmlText(null), '');
  assert.equal(xmlText(42), '42');
});

test('writes degrees with up to seven decimals and never in exponent form', () => {
  assert.equal(formatDegrees(-90.497000149), '-90.4970001');
  assert.equal(formatDegrees(38), '38');
  assert.equal(formatDegrees(0.00000001), '0');
  assert.equal(formatDegrees(-0.00000001), '0');
  assert.equal(formatDegrees(1e-7), '0.0000001');
  assert.equal(formatDegrees(12.5), '12.5');
});

test('KML lists coordinates as lon,lat', () => {
  assert.equal(kmlGeometry(point(-90.5, 38.75)), '<Point><coordinates>-90.5,38.75</coordinates></Point>');
  assert.equal(kmlGeometry({ type: 'LineString', coordinates: [[-90.5, 38.75], [-90.4, 38.8]] }),
    '<LineString><tessellate>1</tessellate><coordinates>-90.5,38.75 -90.4,38.8</coordinates></LineString>');
  assert.equal(kmlGeometry({ type: 'Point', coordinates: [NaN, 1] }), '');
  assert.equal(kmlGeometry(null), '');
});

test('KML polygons keep each hole as its own inner boundary', () => {
  const kml = kmlGeometry({ type: 'Polygon', coordinates: [square(0, 0, 10), square(1, 1, 2), square(5, 5, 2)] });
  assert.equal(kml,
    '<Polygon><outerBoundaryIs><LinearRing><coordinates>0,0 10,0 10,10 0,10 0,0</coordinates></LinearRing></outerBoundaryIs>' +
    '<innerBoundaryIs><LinearRing><coordinates>1,1 3,1 3,3 1,3 1,1</coordinates></LinearRing></innerBoundaryIs>' +
    '<innerBoundaryIs><LinearRing><coordinates>5,5 7,5 7,7 5,7 5,5</coordinates></LinearRing></innerBoundaryIs></Polygon>');
  const multi = kmlGeometry({ type: 'MultiPolygon', coordinates: [[square(0, 0, 1)], [square(5, 5, 1)]] });
  assert.match(multi, /^<MultiGeometry><Polygon>.*<\/Polygon><Polygon>.*<\/Polygon><\/MultiGeometry>$/);
});

test('KML has a folder named after the query and one placemark per result in table order', () => {
  const items = [
    { type: 'way', id: 7, tags: { name: 'Path', highway: 'path' } },
    { type: 'count', id: 0, tags: { total: '3' } },
    { type: 'node', id: 42, lat: 38.75, lon: -90.5, tags: { name: 'Bean', amenity: 'cafe' } },
    { type: 'node', id: 43, tags: { name: 'No geometry' } }
  ];
  const features = [
    feature('node/42', point(-90.5, 38.75)),
    feature('way/7', { type: 'LineString', coordinates: [[-90.5, 38.75], [-90.4, 38.8]] })
  ];
  const { xml, count } = resultsToKml(items, features, { ...options, title: 'cafés & paths', label: 'Live data' });
  assert.equal(count, 2);
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<kml xmlns="http:\/\/www.opengis.net\/kml\/2.2">/);
  assert.match(xml, /<Folder>\n<name>cafés &amp; paths<\/name>\n<description>Live data · © OpenStreetMap contributors, https:\/\/www.openstreetmap.org\/copyright<\/description>/);
  const names = [...xml.matchAll(/<Placemark><name>([^<]*)<\/name>/g)].map(match => match[1]);
  assert.deepEqual(names, ['Path', 'Bean']);
  assert.match(xml, /<Data name="osm_type"><value>node<\/value><\/Data><Data name="osm_id"><value>42<\/value><\/Data><Data name="main_tag"><value>amenity=cafe<\/value><\/Data>/);
  assert.doesNotMatch(xml, /clue_fit|Clue fit/, 'only clue searches carry a clue fit');
});

test('KML descriptions list tags as text that Google Earth cannot read as HTML', () => {
  const items = [{ type: 'node', id: 1, tags: { name: '<img src=x onerror=alert(1)>', note: '<script>alert("x")</script> & co' } }];
  const { xml } = resultsToKml(items, [feature('node/1', point(1, 2))], options);
  assert.doesNotMatch(xml, /<script|<img/);
  const description = xml.match(/<description>([^<]*)<\/description><ExtendedData>/)[1];
  // What Google Earth renders as HTML after the XML is parsed:
  const html = unescapeXml(description);
  assert.equal(html,
    'name = &lt;img src=x onerror=alert(1)&gt;<br>note = &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; co<br>' +
    '<a href="https://www.openstreetmap.org/node/1">View on OpenStreetMap</a>');
  assert.match(xml, /<Placemark><name>&lt;img src=x onerror=alert\(1\)&gt;<\/name>/);
});

test('KML includes clue fit and change where present', () => {
  const items = [{ type: 'node', id: 1, tags: { name: 'A' } }, { type: 'node', id: 2, tags: { name: 'B' } }];
  const features = [feature('node/1', point(1, 2)), feature('node/2', point(3, 4))];
  const { xml } = resultsToKml(items, features, {
    ...options,
    scores: new Map([['node/1', 87.6]]),
    changes: new Map([['node/2', 'removed']]),
    changeLabels: { removed: 'Gone' }
  });
  const [first, second] = xml.split('<Placemark>').slice(1);
  assert.match(first, /<description>Clue fit: 88%&lt;br&gt;name = A/);
  assert.match(first, /<Data name="clue_fit"><value>88<\/value><\/Data>/);
  assert.doesNotMatch(second, /clue_fit/);
  assert.match(second, /<description>Change: Gone&lt;br&gt;/);
  assert.match(second, /<Data name="change"><value>Gone<\/value><\/Data>/);
});

test('empty results give a valid empty folder and GPX file', () => {
  const kml = resultsToKml([], [], { ...options, title: '' });
  assert.equal(kml.count, 0);
  assert.match(kml.xml, /<Folder>\n<name>Atlas Query results<\/name>\n<description>[^<]*<\/description>\n<\/Folder>/);
  const gpx = resultsToGpx([{ type: 'count', id: 0, tags: { total: '0' } }], [], { ...options, title: '  ' });
  assert.equal(gpx.count, 0);
  assert.doesNotMatch(gpx.xml, /<wpt/);
  assert.match(gpx.xml, /<metadata><name>Atlas Query results<\/name>/);
  assert.match(gpx.xml, /<\/metadata>\n<\/gpx>\n$/);
});

test('pairs records with features in record order and skips records without geometry', () => {
  const items = [{ type: 'way', id: 2 }, { type: 'node', id: 1 }, { type: 'node', id: 3 }, { type: 'count', id: 0 }];
  const features = [feature('node/1', point(0, 0)), feature('way/2', point(1, 1)), feature('node/3', null)];
  assert.deepEqual(orderedFeatures(items, features).map(pair => pair.feature.id), ['way/2', 'node/1']);
});

test('GPX waypoints put latitude and longitude in their own attributes', () => {
  const items = [{ type: 'node', id: 42, tags: { name: 'Bean & Co', amenity: 'cafe', note: 'a < b' } }];
  const { xml, count } = resultsToGpx(items, [feature('node/42', point(-90.4970001, 38.7881234))], {
    ...options, title: 'cafés', label: 'Live data', time: '2026-12-16T10:00:00Z', scores: new Map([['node/42', 70.2]])
  });
  assert.equal(count, 1);
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<gpx version="1.1" creator="Atlas Query" xmlns="http:\/\/www.topografix.com\/GPX\/1\/1"/);
  assert.match(xml, /<metadata><name>cafés<\/name><desc>Live data<\/desc><copyright author="OpenStreetMap contributors">.*<\/copyright><link href="https:\/\/www.openstreetmap.org\/copyright"><text>© OpenStreetMap contributors<\/text><\/link><time>2026-12-16T10:00:00.000Z<\/time><\/metadata>/);
  assert.match(xml, /<wpt lat="38.7881234" lon="-90.4970001"><name>Bean &amp; Co<\/name><desc>Clue fit: 70%\nname=Bean &amp; Co\namenity=cafe\nnote=a &lt; b<\/desc><link href="https:\/\/www.openstreetmap.org\/node\/42"><text>OpenStreetMap node 42<\/text><\/link><type>amenity=cafe<\/type><\/wpt>/);
});

test('GPX turns lines into their midpoint along the line and areas into their centroid', () => {
  const items = [{ type: 'way', id: 1 }, { type: 'way', id: 2 }, { type: 'relation', id: 3 }];
  const features = [
    feature('way/1', { type: 'LineString', coordinates: [[0, 0], [0, 1], [0, 3]] }),
    feature('way/2', { type: 'Polygon', coordinates: [square(0, 0, 4)] }),
    feature('relation/3', { type: 'MultiPolygon', coordinates: [[square(10, 10, 4), square(10, 10, 2)]] })
  ];
  const lat = [...resultsToGpx(items, features, options).xml.matchAll(/<wpt lat="([^"]+)" lon="([^"]+)">/g)].map(match => [match[1], match[2]]);
  assert.deepEqual(lat, [['1.5', '0'], ['2', '2'], ['12.3333333', '12.3333333']]);
});

test('representative points', () => {
  // An L-shaped line: its midpoint along the length lies on the line, unlike its centroid.
  // (East-west steps count a little less away from the equator, so it sits just short of the corner.)
  const [lon, lat] = representativePoint({ type: 'LineString', coordinates: [[0, 0], [0, 2], [2, 2]] });
  assert.equal(lon, 0);
  assert.ok(lat > 1.99 && lat < 2, String(lat));
  // Ring orientation does not change the centroid.
  assert.deepEqual(representativePoint({ type: 'Polygon', coordinates: [square(0, 0, 2).reverse()] }), [1, 1]);
  // A hole pulls the centroid away from itself.
  const holed = representativePoint({ type: 'Polygon', coordinates: [square(0, 0, 4), square(0, 0, 2)] });
  assert.deepEqual(holed.map(n => +n.toFixed(6)), [2.333333, 2.333333]);
  // The longest part of a multi-line is used.
  assert.deepEqual(representativePoint({ type: 'MultiLineString', coordinates: [[[0, 0], [0, 1]], [[5, 0], [5, 4]]] }), [5, 2]);
  assert.deepEqual(representativePoint({ type: 'MultiPoint', coordinates: [[0, 0], [2, 4]] }), [1, 2]);
  // A flat area falls back to the middle of its bounding box.
  assert.deepEqual(representativePoint({ type: 'Polygon', coordinates: [[[0, 0], [2, 0], [4, 0], [0, 0]]] }), [2, 0]);
  assert.equal(representativePoint({ type: 'LineString', coordinates: [] }), null);
  assert.equal(representativePoint(null), null);
});
