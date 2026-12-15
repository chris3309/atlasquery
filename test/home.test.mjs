import test from 'node:test';
import assert from 'node:assert/strict';
import { home, isNearHome } from '../public/home.js';

test('opens on St. Louis, Missouri at city zoom', () => {
  assert.deepEqual(home, { center: [38.627, -90.1994], zoom: 12, label: 'St. Louis, MO' });
});

test('names St. Louis only while the map is centered near it', () => {
  assert.equal(isNearHome(...home.center), true);
  assert.equal(isNearHome(38.6365, -90.2850), true); // Forest Park
  assert.equal(isNearHome(38.7887, -90.4974), false); // St. Charles
  assert.equal(isNearHome(37.7705, -122.433), false); // the old San Francisco default
});
