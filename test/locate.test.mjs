import assert from 'node:assert/strict';
import { test } from 'node:test';
import { locateErrorMessage, zoomForAccuracy } from '../public/locate.js';

test('zooms closer for more accurate positions and stays in range', () => {
  assert.equal(zoomForAccuracy(10), 17);
  assert.equal(zoomForAccuracy(50), 16);
  assert.equal(zoomForAccuracy(400), 13);
  assert.equal(zoomForAccuracy(50000), 10);
  assert.equal(zoomForAccuracy(NaN), 15);
  assert.ok(zoomForAccuracy(200) <= zoomForAccuracy(100));
});

test('explains each geolocation error', () => {
  assert.match(locateErrorMessage(1), /blocked/);
  assert.match(locateErrorMessage(3), /too long/);
  assert.match(locateErrorMessage(0), /cannot share/);
  assert.match(locateErrorMessage(2), /unavailable/);
});
