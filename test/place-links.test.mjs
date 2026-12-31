import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coordinateText, moreMapLinks, placeLinks } from '../public/place-links.js';

test('builds Google Maps, Street View and Mapillary links for a point', () => {
  const links = placeLinks(37.7705123456, -122.4330987654);
  assert.deepEqual(links.map(link => link.label), ['Google Maps', 'Street View', 'Mapillary']);
  assert.equal(links[0].href, 'https://www.google.com/maps/search/?api=1&query=37.770512%2C-122.433099');
  assert.equal(links[1].href, 'https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=37.770512%2C-122.433099');
  assert.equal(links[2].href, 'https://www.mapillary.com/app/?lat=37.770512&lng=-122.433099&z=17');
});

test('keeps whole coordinates short and rejects invalid points', () => {
  assert.equal(placeLinks(1, 2)[2].href, 'https://www.mapillary.com/app/?lat=1&lng=2&z=17');
  assert.deepEqual(placeLinks(NaN, 2), []);
  assert.deepEqual(placeLinks(91, 2), []);
  assert.deepEqual(placeLinks(10, 181), []);
});

test('formats coordinates for copying', () => {
  assert.equal(coordinateText(38.7881234567, -90.4970001), '38.788123, -90.497');
  assert.equal(coordinateText(null, 2), '');
});

test('builds Bing, Apple, Yandex and Google Earth imagery links, Yandex longitude first', () => {
  const links = moreMapLinks(37.7705123456, -122.4330987654);
  assert.deepEqual(links.map(link => link.label), ['Bing', 'Apple', 'Yandex', 'Google Earth']);
  assert.equal(links[0].href, 'https://www.bing.com/maps?cp=37.770512~-122.433099&lvl=18&style=a');
  assert.equal(links[1].href, 'https://maps.apple.com/?ll=37.770512,-122.433099&q=37.770512,-122.433099&z=18&t=h');
  assert.equal(links[2].href, 'https://yandex.com/maps/?ll=-122.433099,37.770512&z=18&l=sat&pt=-122.433099,37.770512');
  assert.equal(links[3].href, 'https://earth.google.com/web/@37.770512,-122.433099,0a,800d,35y,0h,0t,0r');
  for (const link of links) assert.doesNotThrow(() => new URL(link.href));
});

test('more imagery links reject invalid points', () => {
  assert.deepEqual(moreMapLinks(NaN, 2), []);
  assert.deepEqual(moreMapLinks(-91, 2), []);
  assert.deepEqual(moreMapLinks(10, -181), []);
});
