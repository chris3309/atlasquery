import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildShareHash, parseShareHash } from '../public/share-link.js';

const query = '// Cafés & "tea" + more\n[out:json][timeout:20];\nnwr["amenity"="cafe"]({{bbox}});\nout geom;';

test('round-trips a query and map view through the URL hash', () => {
  const hash = buildShareHash(query, { lat: 37.770512345, lng: -122.433, zoom: 13.4 });
  assert.match(hash, /^#q=.+&map=13%2F37\.77051%2F-122\.43300$/);
  assert.deepEqual(parseShareHash(hash), { query, view: { lat: 37.77051, lng: -122.433, zoom: 13 } });
});

test('keeps the query when the map view is missing or out of range', () => {
  const only = '#' + new URLSearchParams({ q: query }).toString();
  assert.deepEqual(parseShareHash(only), { query, view: null });
  const bad = '#' + new URLSearchParams({ q: query, map: '40/95/10' }).toString();
  assert.equal(parseShareHash(bad).view, null);
});

test('ignores empty, oversized and unrelated hashes', () => {
  assert.equal(parseShareHash(''), null);
  assert.equal(parseShareHash('#results'), null);
  assert.equal(parseShareHash('#q=%20%20'), null);
  assert.equal(parseShareHash('#' + new URLSearchParams({ q: 'x'.repeat(30001) })), null);
});
