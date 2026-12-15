import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csvCell, isOsmRecord, osmUrl, resultsToCsv } from '../public/csv-export.js';

const options = {
  name: item => item.tags?.name || `Unnamed ${item.type}`,
  tag: item => item.tags?.amenity ? `amenity=${item.tags.amenity}` : '—',
  coordinates: item => Number.isFinite(item.lat) ? [item.lat, item.lon] : null
};

test('quotes commas, quotes and line breaks, and neutralizes formula text', () => {
  assert.equal(csvCell('Blue Bottle'), 'Blue Bottle');
  assert.equal(csvCell('Café, "Main"'), '"Café, ""Main"""');
  assert.equal(csvCell('line\nbreak'), '"line\nbreak"');
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('@sum'), "'@sum");
  assert.equal(csvCell(-90.1234567), '-90.1234567');
  assert.equal(csvCell(null), '');
});

test('exports records in order with coordinates, links and tags', () => {
  const items = [
    { type: 'node', id: 42, lat: 38.7881234, lon: -90.4970001, tags: { name: 'Bean, Inc.', amenity: 'cafe' } },
    { type: 'way', id: 7, tags: { highway: 'path' } },
    { type: 'count', tags: { total: '3' } }
  ];
  const { csv, count } = resultsToCsv(items, options);
  assert.equal(count, 2);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'name,osm_type,osm_id,main_tag,latitude,longitude,osm_url,tags');
  assert.equal(lines[1], '"Bean, Inc.",node,42,amenity=cafe,38.7881234,-90.4970001,https://www.openstreetmap.org/node/42,"{""name"":""Bean, Inc."",""amenity"":""cafe""}"');
  assert.equal(lines[2], 'Unnamed way,way,7,,,,https://www.openstreetmap.org/way/7,"{""highway"":""path""}"');
  assert.equal(lines[3], '');
  assert.equal(lines.length, 4);
});

test('adds a clue fit column only for clue searches', () => {
  const items = [{ type: 'node', id: 1, lat: 1, lon: 2 }, { type: 'node', id: 2, lat: 3, lon: 4 }];
  const { csv } = resultsToCsv(items, { ...options, scores: new Map([['node/1', 87.6]]) });
  const lines = csv.split('\r\n');
  assert.match(lines[0], /,longitude,clue_fit,osm_url,/);
  assert.match(lines[1], /^Unnamed node,node,1,,1,2,88,/);
  assert.match(lines[2], /^Unnamed node,node,2,,3,4,,/);
});

test('links only real OSM elements', () => {
  assert.equal(osmUrl({ type: 'relation', id: 5 }), 'https://www.openstreetmap.org/relation/5');
  assert.equal(osmUrl({ type: 'node', id: -1 }), '');
  assert.equal(osmUrl({ type: 'area', id: 3600000005 }), '');
});

test('leaves out Overpass count summaries, which carry id 0', () => {
  // Overpass returns `out count` as one element of type "count" with id 0.
  const summary = { type: 'count', id: 0, tags: { nodes: '2', ways: '0', relations: '0', total: '2' } };
  assert.equal(isOsmRecord(summary), false);
  assert.equal(isOsmRecord({ type: 'node', id: 1 }), true);
  assert.equal(isOsmRecord({ type: 'area', id: 3600000005 }), false);
  const { csv, count } = resultsToCsv([summary], options);
  assert.equal(count, 0);
  assert.equal(csv, 'name,osm_type,osm_id,main_tag,latitude,longitude,osm_url,tags\r\n');
  const mixed = resultsToCsv([{ type: 'node', id: 9, lat: 1, lon: 2 }, summary], options);
  assert.equal(mixed.count, 1);
});

test('a "Changes since" export labels each row so gone results are not mixed in unmarked', () => {
  const items = [
    { type: 'node', id: 1, lat: 1, lon: 2, tags: { name: 'New', amenity: 'cafe' } },
    { type: 'node', id: 2, lat: 1, lon: 2, tags: { name: 'Closed', amenity: 'cafe' } }
  ];
  const changes = new Map([['node/1', 'added'], ['node/2', 'removed']]);
  const lines = resultsToCsv(items, { ...options, changes, changeLabels: { added: 'Added', removed: 'Gone' } }).csv.split('\r\n');
  assert.equal(lines[0], 'name,osm_type,osm_id,main_tag,latitude,longitude,change,osm_url,tags');
  assert.match(lines[1], /^New,node,1,amenity=cafe,1,2,Added,/);
  assert.match(lines[2], /^Closed,node,2,amenity=cafe,1,2,Gone,/);
  assert.doesNotMatch(resultsToCsv(items, options).csv, /change/, 'ordinary exports have no change column');
});
