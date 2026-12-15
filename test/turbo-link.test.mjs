import assert from 'node:assert/strict';
import { test } from 'node:test';
import { turboUrl } from '../public/turbo-link.js';

const query = '[out:json][timeout:20];\nnwr["amenity"="cafe"]({{bbox}});\nout geom;';

test('passes the query and map view to Overpass Turbo without running it', () => {
  const url = new URL(turboUrl(query, { lat: 37.7705, lng: -122.433, zoom: 13.2 }));
  assert.equal(url.origin + url.pathname, 'https://overpass-turbo.eu/');
  assert.equal(url.searchParams.get('Q'), query);
  assert.equal(url.searchParams.get('C'), '37.77050;-122.43300;13');
  assert.equal(url.searchParams.has('R'), false);
});

test('leaves out a missing or invalid map view', () => {
  assert.equal(new URL(turboUrl(query)).searchParams.has('C'), false);
  assert.equal(new URL(turboUrl(query, { lat: NaN, lng: 0, zoom: 3 })).searchParams.has('C'), false);
});
