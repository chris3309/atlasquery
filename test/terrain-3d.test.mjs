import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cameraFromLeaflet, clampExaggeration, defaultExaggeration, describeResults3d, formatExaggeration, inertExcept, metersPerPixel, orbitBearing,
  orbitPreference, representativePoint, results3d, skyFor, tileTemplate, vectorStyleUrl, wrapLongitude
} from '../public/terrain-3d-model.js';
import { terrainTileTemplate, terrainTileUrl } from '../public/terrain.js';

test('the camera centers on the Leaflet bounds one zoom level lower', () => {
  const camera = cameraFromLeaflet({ south: 38.5, west: -90.4, north: 38.7, east: -90.0, zoom: 12 }, { pitch: 60, bearing: -20 });
  assert.deepEqual(camera, { center: [-90.2, 38.6], zoom: 11, pitch: 60, bearing: -20 });
  assert.deepEqual(cameraFromLeaflet({ south: 0, west: 0, north: 1, east: 1, zoom: 0.5 }).zoom, 0);
  assert.equal(cameraFromLeaflet({ south: 0, west: 0, north: 1, east: 1, zoom: 13.4 }).zoom, 12.4);
});

test('the camera wraps longitude across the antimeridian and clamps latitude', () => {
  const pacific = cameraFromLeaflet({ south: -20, west: 170, north: -10, east: 200, zoom: 6 });
  assert.equal(pacific.center[0], -175);
  const pole = cameraFromLeaflet({ south: 80, west: -10, north: 89.9, east: 10, zoom: 4 });
  assert.ok(pole.center[1] <= 85.0511);
  assert.equal(wrapLongitude(190), -170);
  assert.equal(wrapLongitude(180), 180);
  assert.equal(wrapLongitude(-540), -180);
  assert.throws(() => cameraFromLeaflet({ south: NaN, west: 0, north: 1, east: 1, zoom: 3 }));
});

test('exaggeration stays between 1x and 3x in tenths', () => {
  assert.equal(clampExaggeration('2.34'), 2.3);
  assert.equal(clampExaggeration(0.2), 1);
  assert.equal(clampExaggeration(9), 3);
  assert.equal(clampExaggeration(null), defaultExaggeration);
  assert.equal(clampExaggeration(''), defaultExaggeration);
  assert.equal(clampExaggeration('steep'), defaultExaggeration);
  assert.equal(formatExaggeration(2), '2.0×');
});

test('orbit turns slowly, wraps the bearing and ignores long pauses', () => {
  assert.equal(orbitBearing(0, 250), 1);
  assert.equal(orbitBearing(0, 100, 10), 1);
  assert.equal(orbitBearing(179.5, 250), -179.5);
  assert.equal(orbitBearing(179, 250), 180);
  assert.equal(orbitBearing(10, 5000), 11, 'a frame after a stall moves at most a quarter second');
  assert.equal(orbitBearing(10, -40), 10);
  assert.equal(orbitPreference('on'), true);
  assert.equal(orbitPreference('off'), false);
  assert.equal(orbitPreference(null), false);
});

test('Leaflet tile templates carry over only with plain z, x and y placeholders', () => {
  const eox = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg';
  assert.equal(tileTemplate(eox), eox);
  assert.equal(tileTemplate('https://{s}.tile.example.org/{z}/{x}/{y}.png'), null);
  assert.equal(tileTemplate('https://tile.example.org/{z}/{x}/{y}{r}.png'), null);
  assert.equal(tileTemplate('http://tile.example.org/{z}/{x}/{y}.png'), null);
  assert.equal(tileTemplate('https://tile.example.org/{z}/{x}.png'), null);
  assert.equal(tileTemplate(undefined), null);
  assert.equal(vectorStyleUrl('light'), 'https://tiles.openfreemap.org/styles/positron');
  assert.equal(vectorStyleUrl('dark'), 'https://tiles.openfreemap.org/styles/dark');
});

test('the 3D view reuses the line-of-sight Terrarium tiles', () => {
  assert.match(terrainTileTemplate, /^https:\/\/s3\.amazonaws\.com\/elevation-tiles-prod\/terrarium\/\{z\}\/\{x\}\/\{y\}\.png$/);
  assert.equal(terrainTileUrl(10, 261, 389), 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/10/261/389.png');
});

test('sky colors follow the basemap', () => {
  assert.equal(skyFor('dark')['fog-color'], '#0f1419');
  assert.notEqual(skyFor('light')['sky-color'], skyFor('dark')['sky-color']);
});

test('representative points use the middle of the bounding box', () => {
  assert.deepEqual(representativePoint({ type: 'Point', coordinates: [-90.2, 38.6] }), [-90.2, 38.6]);
  assert.deepEqual(representativePoint({ type: 'LineString', coordinates: [[0, 0], [2, 4], [1, 1]] }), [1, 2]);
  assert.deepEqual(representativePoint({ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [0, 0] }, { type: 'Point', coordinates: [4, 2] }] }), [2, 1]);
  assert.equal(representativePoint({ type: 'Point', coordinates: [] }), null);
  assert.equal(representativePoint(null), null);
});

test('results become glowing points, pillars, low areas and lines', () => {
  const features = [
    { type: 'Feature', id: 'node/1', properties: { tags: { name: 'Café' } }, geometry: { type: 'Point', coordinates: [-90.2, 38.6] } },
    { type: 'Feature', id: 'way/2', properties: { tags: {} }, geometry: { type: 'Polygon', coordinates: [[[-90.3, 38.5], [-90.29, 38.5], [-90.29, 38.51], [-90.3, 38.5]]] } },
    { type: 'Feature', id: 'way/3', properties: {}, geometry: { type: 'LineString', coordinates: [[-90.1, 38.6], [-90.05, 38.62]] } },
    { type: 'Feature', id: 'node/4', properties: {}, geometry: null }
  ];
  const { collection, shown, total } = results3d(features, { zoom: 14 });
  assert.equal(collection.type, 'FeatureCollection');
  assert.equal(shown, 3);
  assert.equal(total, 3);
  const kinds = collection.features.map(feature => feature.properties.kind);
  assert.deepEqual(kinds, ['point', 'pillar', 'point', 'pillar', 'area', 'point', 'pillar', 'line']);
  const pillar = collection.features[1];
  assert.equal(pillar.geometry.type, 'Polygon');
  const ring = pillar.geometry.coordinates[0];
  assert.deepEqual(ring[0], ring[ring.length - 1], 'the pillar footprint is a closed ring');
  const expected = metersPerPixel(38.6, 14) * 70;
  assert.ok(Math.abs(pillar.properties.height - expected) < .1);
  assert.equal(collection.features[0].properties.name, 'Café');
  assert.ok(Math.abs(collection.features[4].properties.height - collection.features[3].properties.height / 4) < .1);
});

test('pillars stay visible when zoomed far in or out, and large result sets are capped', () => {
  const point = { type: 'Feature', id: 'n', properties: {}, geometry: { type: 'Point', coordinates: [0, 0] } };
  const arctic = { ...point, geometry: { type: 'Point', coordinates: [20, 80] } };
  assert.equal(results3d([arctic], { zoom: 19 }).collection.features[1].properties.height, 12);
  assert.equal(results3d([point], { zoom: 2 }).collection.features[1].properties.height, 3000);
  const many = Array.from({ length: 30 }, (_, index) => ({ ...point, id: `n${index}` }));
  const capped = results3d(many, { limit: 10 });
  assert.equal(capped.shown, 10);
  assert.equal(capped.total, 30);
  assert.equal(describeResults3d(capped), '10 of 30 results in 3D');
  assert.equal(describeResults3d(results3d([point])), '1 result in 3D');
  assert.match(describeResults3d(results3d([])), /No results yet/);
  assert.equal(results3d(undefined).shown, 0);
});

test('results that are gone today in a Changes since comparison are left out of 3D', () => {
  const at = (id, change) => ({ type: 'Feature', id, properties: change ? { change } : {}, geometry: { type: 'Point', coordinates: [-90.2, 38.6] } });
  const { collection, shown, total } = results3d([at('node/1', 'added'), at('node/2', 'removed'), at('node/3', 'unchanged'), at('node/4')]);
  assert.equal(shown, 3);
  assert.equal(total, 3);
  assert.deepEqual([...new Set(collection.features.map(feature => feature.properties.id))], ['node/1', 'node/3', 'node/4']);
  assert.equal(describeResults3d(results3d([at('node/2', 'removed')])), describeResults3d({ shown: 0, total: 0 }));
  const capped = results3d([at('node/1', 'removed'), at('node/2'), at('node/3')], { limit: 1 });
  assert.equal(capped.shown, 1);
  assert.equal(capped.total, 2);
  assert.equal(capped.collection.features[0].properties.id, 'node/2');
});

test('the 2D map and its controls are inert while 3D is open, and come back on close', () => {
  const overlay = { inert: false };
  const controls = { inert: false };
  const map = { inert: false };
  const alreadyInert = { inert: true };
  const restore = inertExcept({ children: [map, controls, alreadyInert, overlay] }, overlay);
  assert.deepEqual([map.inert, controls.inert, alreadyInert.inert, overlay.inert], [true, true, true, false]);
  restore();
  assert.deepEqual([map.inert, controls.inert, alreadyInert.inert, overlay.inert], [false, false, true, false]);
  assert.doesNotThrow(() => inertExcept(null, overlay)());
});
