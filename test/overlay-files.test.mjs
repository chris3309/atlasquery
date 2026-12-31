import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  cleanGeometry, countsText, featureLabel, isOverlayFile, overlayKind, overlayLimits, OverlayFileError, parseOverlayFile,
  parseXml, plainText, vertexCount
} from '../public/overlay-files.js';
import { overlayColor, overlayColors, popupRows } from '../public/overlay-tool.js';
import { countedTools } from '../public/map-tools-menu.js';
import { filterActions, paletteActions } from '../public/command-palette.js';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('the file kind comes from the name, then the first characters', () => {
  assert.equal(overlayKind('track.GPX'), 'gpx');
  assert.equal(overlayKind('places.kml'), 'kml');
  assert.equal(overlayKind('areas.geojson'), 'geojson');
  assert.equal(overlayKind('areas.json'), 'geojson');
  assert.equal(overlayKind('map.kmz'), 'kmz');
  assert.equal(overlayKind('export', '\uFEFF  <?xml version="1.0"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">'), 'kml');
  assert.equal(overlayKind('export', '<gpx version="1.1">'), 'gpx');
  assert.equal(overlayKind('export', ' {"type":"FeatureCollection"}'), 'geojson');
  assert.equal(overlayKind('notes.txt', 'hello'), null);
  assert.equal(isOverlayFile({ name: 'a.kml' }), true);
  assert.equal(isOverlayFile({ name: 'blob', type: 'application/gpx+xml' }), true);
  assert.equal(isOverlayFile({ name: 'photo.jpg', type: 'image/jpeg' }), false);
  assert.equal(isOverlayFile(null), false);
});

test('the XML reader handles CDATA, comments, entities, prefixes and self-closing tags', () => {
  const root = parseXml('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><!-- note --><a:root k="1 &gt; 0" q=\'x\'><b/><c>A &amp; B &#x41;&#66;<![CDATA[<i>raw</i>]]></c></a:root>');
  const node = root.children[0];
  assert.equal(node.name, 'root');
  assert.deepEqual(node.attributes, { k: '1 > 0', q: 'x' });
  assert.equal(node.children[0].name, 'b');
  assert.equal(node.children[1].text, 'A & B AB<i>raw</i>');
  assert.throws(() => parseXml('<a><b></a>'), OverlayFileError);
  assert.throws(() => parseXml('<a>'), /never closed/);
  assert.throws(() => parseXml('<a><!-- open'), /comment/);
});

test('GeoJSON: collections, single features and bare geometries, with bad positions dropped', () => {
  const collection = parseOverlayFile('a.geojson', JSON.stringify({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { name: 'Tower', height: 30, tags: { a: 1 }, none: null }, geometry: { type: 'Point', coordinates: [-90.2, 38.6, 150] } },
      { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[0, 0], [200, 0], [1, 1]] } },
      { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]]] } },
      { type: 'Feature', properties: {}, geometry: null },
      { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [0, 95] } }
    ]
  }));
  assert.equal(collection.kind, 'geojson');
  assert.deepEqual(collection.counts, { point: 1, line: 1, area: 1 });
  assert.equal(collection.skipped, 2);
  assert.deepEqual(collection.features[0].geometry.coordinates, [-90.2, 38.6], 'altitude dropped');
  assert.deepEqual(collection.features[0].properties, { name: 'Tower', height: 30, tags: '{"a":1}' });
  assert.deepEqual(collection.features[1].geometry.coordinates, [[0, 0], [1, 1]], 'the out-of-range position is dropped');
  assert.deepEqual(collection.features[2].geometry.coordinates[0], [[0, 0], [1, 0], [1, 1], [0, 0]], 'the ring is closed');
  assert.equal(parseOverlayFile('f.json', '{"type":"Feature","properties":null,"geometry":{"type":"Point","coordinates":[1,2]}}').features.length, 1);
  assert.equal(parseOverlayFile('g.json', '\uFEFF{"type":"MultiPoint","coordinates":[[1,2],[3,4]]}').counts.point, 1);
  assert.throws(() => parseOverlayFile('x.json', '{oops'), /not valid JSON/);
  assert.throws(() => parseOverlayFile('x.json', '{"type":"FeatureCollection","features":[]}'), /no features/);
  assert.throws(() => parseOverlayFile('x.json', '{"type":"FeatureCollection","features":[{"type":"Feature","geometry":null}]}'), /no valid coordinates/);
  assert.throws(() => parseOverlayFile('x.json', '{"hello":1}'), /not GeoJSON/);
});

test('KML: placemarks with points, lines, polygons with holes, multi-geometries and tracks', () => {
  const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><name>Trip</name>
  <Folder><Placemark><name>Camp</name><description><![CDATA[<p>Night 1<br>by the <b>river</b></p>]]></description>
    <ExtendedData><Data name="night"><value>1</value></Data><SchemaData><SimpleData name="kind">tent</SimpleData></SchemaData></ExtendedData>
    <Point><coordinates>-90.25,38.62,0</coordinates></Point></Placemark></Folder>
  <Placemark><name>Road</name><LineString><coordinates>
    -90.2,38.6,0 -90.21,38.61,0
    -90.22,38.62,0</coordinates></LineString></Placemark>
  <Placemark><name>Field</name><Polygon><outerBoundaryIs><LinearRing><coordinates>0,0 4,0 4,4 0,4 0,0</coordinates></LinearRing></outerBoundaryIs>
    <innerBoundaryIs><LinearRing><coordinates>1,1 2,1 2,2 1,1</coordinates></LinearRing></innerBoundaryIs></Polygon></Placemark>
  <Placemark><name>Both</name><MultiGeometry><Point><coordinates>1,1</coordinates></Point><LineString><coordinates>1,1 2,2</coordinates></LineString></MultiGeometry></Placemark>
  <Placemark><name>Walk</name><gx:Track><when>2026-01-01T00:00:00Z</when><gx:coord>-90.1 38.6 150</gx:coord><gx:coord>-90.11 38.61 151</gx:coord></gx:Track></Placemark>
  <Placemark><name>Empty</name></Placemark>
</Document></kml>`;
  const parsed = parseOverlayFile('trip.kml', kml);
  assert.equal(parsed.kind, 'kml');
  assert.equal(parsed.features.length, 5);
  assert.equal(parsed.skipped, 1);
  const [camp, road, field, both, walk] = parsed.features;
  assert.deepEqual(camp.properties, { name: 'Camp', description: 'Night 1\nby the river', night: '1', kind: 'tent' });
  assert.deepEqual(camp.geometry, { type: 'Point', coordinates: [-90.25, 38.62] });
  assert.equal(road.geometry.coordinates.length, 3);
  assert.equal(field.geometry.type, 'Polygon');
  assert.equal(field.geometry.coordinates.length, 2, 'the hole is kept');
  assert.equal(both.geometry.type, 'GeometryCollection');
  assert.deepEqual(walk.geometry, { type: 'LineString', coordinates: [[-90.1, 38.6], [-90.11, 38.61]] });
  assert.deepEqual(parsed.counts, { point: 2, line: 2, area: 1 });
  assert.throws(() => parseOverlayFile('map.kmz', 'PK'), /Unzip it/);
});

test('GPX: waypoints, routes and tracks with their segments', () => {
  const gpx = `<?xml version="1.0"?><gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>Hike</name></metadata>
  <wpt lat="38.6" lon="-90.2"><ele>140</ele><name>Start &amp; parking</name><desc>Lot B</desc></wpt>
  <rte><name>Plan</name><rtept lat="38.6" lon="-90.2"/><rtept lat="38.7" lon="-90.3"/></rte>
  <trk><name>Day 1</name><trkseg><trkpt lat="38.6" lon="-90.2"><time>2026-01-01T10:00:00Z</time></trkpt><trkpt lat="38.61" lon="-90.21"/></trkseg>
    <trkseg><trkpt lat="38.62" lon="-90.22"/><trkpt lat="38.63" lon="-90.23"/></trkseg><trkseg><trkpt lat="1" lon="1"/></trkseg></trk>
  <wpt lat="bad" lon="1"><name>Broken</name></wpt>
</gpx>`;
  const parsed = parseOverlayFile('hike.gpx', gpx);
  assert.equal(parsed.features.length, 3);
  assert.equal(parsed.skipped, 1);
  const [start, plan, day] = parsed.features;
  assert.deepEqual(start.properties, { gpx: 'waypoint', name: 'Start & parking', description: 'Lot B', ele: '140' });
  assert.deepEqual(plan.geometry.coordinates, [[-90.2, 38.6], [-90.3, 38.7]]);
  assert.equal(day.geometry.type, 'MultiLineString');
  assert.equal(day.geometry.coordinates.length, 2, 'the one-point segment is dropped');
  assert.throws(() => parseOverlayFile('x.gpx', '<kml></kml>'), /no <gpx>/);
});

test('past the limits the rest of the file is left out and marked truncated', () => {
  const features = Array.from({ length: overlayLimits.features + 5 }, (_, index) => ({
    type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [index % 180, 0] }
  }));
  const parsed = parseOverlayFile('many.geojson', JSON.stringify({ type: 'FeatureCollection', features }));
  assert.equal(parsed.features.length, overlayLimits.features);
  assert.equal(parsed.truncated, true);
  assert.throws(() => parseOverlayFile('big.geojson', ' '.repeat(overlayLimits.bytes + 1)), /25 MB/);
});

test('geometry helpers', () => {
  assert.equal(cleanGeometry({ type: 'Circle', coordinates: [0, 0] }), null);
  assert.equal(cleanGeometry({ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [500, 0] }] }), null);
  assert.equal(vertexCount({ type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]]] }), 4);
  assert.equal(vertexCount({ type: 'Point', coordinates: [0, 0] }), 1);
  assert.equal(vertexCount({ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [0, 0] }, { type: 'LineString', coordinates: [[0, 0], [1, 1]] }] }), 3);
});

test('labels, counts and popup rows', () => {
  assert.equal(featureLabel({ name: '  Camp ' }), 'Camp');
  assert.equal(featureLabel({ title: 'T' }), 'T');
  assert.equal(featureLabel({}, { type: 'LineString' }), 'Line');
  assert.equal(featureLabel({}, { type: 'MultiPolygon' }), 'Area');
  assert.equal(featureLabel({}, null), 'Feature');
  assert.equal(countsText({ point: 1, line: 0, area: 2 }), '1 point, 2 areas');
  assert.equal(countsText({ point: 1200 }), '1,200 points');
  assert.equal(countsText({}), 'Nothing to draw');
  assert.equal(plainText('<b>A</b> &amp; <i>B</i><br/>C'), 'A & B\nC');
  const { rows, more } = popupRows({ name: 'Camp', night: 1, empty: '', kind: 'tent' }, 'Camp', 1);
  assert.deepEqual(rows, [['night', '1']]);
  assert.equal(more, 1);
  assert.equal(overlayColor(0), overlayColors[0]);
  assert.equal(overlayColor(overlayColors.length), overlayColors[0]);
});

test('Overlay files is in Map tools, counted, in the palette and has its panel', () => {
  assert.ok(countedTools.includes('overlay-toggle'));
  assert.ok(html.includes('id="overlay-toggle"'));
  assert.ok(html.includes('id="overlay-panel"'));
  for (const name of ['close', 'open', 'clear', 'status', 'list']) assert.ok(html.includes(`data-overlay="${name}"`), name);
  assert.ok(paletteActions.some(action => action.target === '#overlay-toggle'));
  for (const query of ['overlay', 'import', 'open file']) assert.equal(filterActions(paletteActions, query)[0]?.action.id, 'overlay', query);
  assert.equal(filterActions(paletteActions, 'flame')[0]?.action.id, 'fire');
});
