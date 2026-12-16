import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clampFraction, clipPolygon, clipRect, dailySource, defaultSides, dividerX, fractionAt, parseSource, satelliteSource,
  sideDay, sideLabel, sideTiles, sourceGroups, stepFraction, waybackSource
} from '../public/compare.js';
import { parseReleases, waybackAttribution } from '../public/wayback.js';
import { gibsAttribution } from '../public/gibs.js';
import { formatDay } from '../public/time-machine.js';

const entry = (day, release) => ({
  itemTitle: `World Imagery (Wayback ${day})`,
  itemURL: `https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/${release}/{level}/{row}/{col}`,
  metadataLayerUrl: `https://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_${day.slice(0, 4)}_r01/MapServer`
});
// Release numbers are not in date order in Esri's file, as here; parseReleases sorts them newest first.
const releases = parseReleases({
  3692: entry('2026-11-18', 3692),
  43291: entry('2026-10-29', 43291),
  64776: entry('2023-08-31', 64776),
  10: entry('2014-02-20', 10)
});
const modis = dailySource('MODIS_Terra_CorrectedReflectance_TrueColor');
const viirs = dailySource('VIIRS_SNPP_CorrectedReflectance_TrueColor');
const now = new Date('2026-12-16T01:30:00Z');
const satellite = { url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg', maxNativeZoom: 14, attribution: 'EOx' };

test('reads each kind of source and rejects anything else', () => {
  assert.deepEqual(parseSource('wayback:64776'), { kind: 'wayback', release: 64776 });
  assert.deepEqual(parseSource(satelliteSource), { kind: 'satellite' });
  assert.deepEqual(parseSource(modis), { kind: 'daily', layerId: 'MODIS_Terra_CorrectedReflectance_TrueColor' });
  for (const value of ['', null, 'wayback:', 'wayback:-3', 'wayback:3x', 'daily:Unknown_Layer', 'dark', 'Satellite']) {
    assert.equal(parseSource(value), null, String(value));
  }
  assert.equal(waybackSource(10), 'wayback:10');
});

test('defaults to the oldest release on the left and the newest on the right', () => {
  assert.deepEqual(defaultSides(releases), { left: 'wayback:10', right: 'wayback:3692' });
  assert.deepEqual(defaultSides(releases, null), { left: 'wayback:10', right: 'wayback:3692' });
});

test('with the time machine on, the left side shows the release for its date', () => {
  assert.deepEqual(defaultSides(releases, '2024-05-01'), { left: 'wayback:64776', right: 'wayback:3692' });
  assert.deepEqual(defaultSides(releases, '2026-10-29'), { left: 'wayback:43291', right: 'wayback:3692' });
  // Before the first release, the oldest one.
  assert.deepEqual(defaultSides(releases, '2013-01-01'), { left: 'wayback:10', right: 'wayback:3692' });
});

test('without Wayback releases, compares the Satellite basemap with daily VIIRS imagery', () => {
  assert.deepEqual(defaultSides([]), { left: 'satellite', right: viirs });
  assert.deepEqual(defaultSides(null, '2024-05-01'), { left: 'satellite', right: viirs });
});

test('lists every release newest first, then Satellite and the daily layers', () => {
  const groups = sourceGroups(releases);
  assert.deepEqual(groups.map(group => group.label), ['Wayback releases', 'Other imagery']);
  assert.deepEqual(groups[0].options.map(option => option.value), ['wayback:3692', 'wayback:43291', 'wayback:64776', 'wayback:10']);
  assert.equal(groups[0].options[3].label, `Wayback · ${formatDay('2014-02-20')}`);
  assert.deepEqual(groups[1].options.map(option => option.value), ['satellite', modis, viirs]);
  assert.deepEqual(sourceGroups([]).map(group => group.label), ['Other imagery']);
});

test('labels each side with what it shows and its date', () => {
  assert.equal(sideLabel('wayback:10', { releases }), `Wayback · released ${formatDay('2014-02-20')}`);
  assert.equal(sideLabel('wayback:999', { releases }), 'Wayback release unavailable');
  assert.equal(sideLabel(satelliteSource), 'Satellite · EOxCloudless 2016');
  assert.equal(sideLabel(viirs, { day: '2026-12-15' }), `Daily · VIIRS Suomi NPP · ${formatDay('2026-12-15')} UTC`);
  assert.equal(sideLabel('nothing'), 'No imagery');
});

test('a daily side shows the picked day, else the time machine date, else yesterday, within the layer', () => {
  assert.equal(sideDay('wayback:10', { now }), null);
  assert.equal(sideDay(satelliteSource, { now }), null);
  assert.deepEqual(sideDay(modis, { now }), { day: '2026-12-15', clamped: null, start: '2000-02-24' });
  assert.deepEqual(sideDay(modis, { timeMachineDay: '2019-07-04', now }), { day: '2019-07-04', clamped: null, start: '2000-02-24' });
  assert.deepEqual(sideDay(modis, { pickedDay: '2010-01-02', timeMachineDay: '2019-07-04', now }), { day: '2010-01-02', clamped: null, start: '2000-02-24' });
  assert.deepEqual(sideDay(viirs, { pickedDay: '2010-01-02', now }), { day: '2015-11-24', clamped: 'start', start: '2015-11-24' });
  assert.deepEqual(sideDay(viirs, { pickedDay: '2026-12-16', now }), { day: '2026-12-15', clamped: 'end', start: '2015-11-24' });
});

test('builds tiles from the Wayback release, the EOx basemap and GIBS', () => {
  const wayback = sideTiles('wayback:64776', { releases });
  assert.equal(wayback.url, 'https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/64776/{z}/{y}/{x}');
  assert.equal(wayback.key, wayback.url);
  assert.equal(wayback.attribution, `${waybackAttribution} (2023-08-31 release)`);
  assert.equal(wayback.maxNativeZoom, undefined);
  assert.equal(sideTiles('wayback:999', { releases }), null);

  assert.deepEqual(sideTiles(satelliteSource, { satellite }), { key: satellite.url, url: satellite.url, maxNativeZoom: 14, attribution: 'EOx' });
  assert.equal(sideTiles(satelliteSource), null);

  const daily = sideTiles(modis, { day: '2026-12-15' });
  assert.equal(daily.url, 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/2026-12-15/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg');
  assert.equal(daily.maxNativeZoom, 9);
  assert.equal(daily.attribution, `${gibsAttribution} (MODIS Terra, 2026-12-15)`);
  // Another day is another layer.
  assert.notEqual(sideTiles(modis, { day: '2026-12-14' }).key, daily.key);
  assert.equal(sideTiles('nothing'), null);
});

test('keeps the divider on the map and follows the pointer', () => {
  assert.equal(clampFraction(-0.2), 0);
  assert.equal(clampFraction(1.4), 1);
  assert.equal(clampFraction(NaN), 0.5);
  assert.equal(clampFraction(0.3), 0.3);
  assert.equal(fractionAt(300, 100, 800), 0.25);
  assert.equal(fractionAt(50, 100, 800), 0);
  assert.equal(fractionAt(1000, 100, 800), 1);
  assert.equal(fractionAt(300, 100, 0), 0.5);
  assert.equal(dividerX(0.5, 801), 401);
  assert.equal(dividerX(2, 800), 800);
});

test('moves the divider with the arrow, page, Home and End keys', () => {
  assert.equal(stepFraction(0.5, 'ArrowLeft'), 0.48);
  assert.equal(stepFraction(0.5, 'ArrowRight'), 0.52);
  assert.equal(stepFraction(0.5, 'ArrowUp'), 0.52);
  assert.equal(stepFraction(0.5, 'ArrowDown'), 0.48);
  assert.equal(stepFraction(0.5, 'ArrowRight', { large: true }), 0.6);
  assert.equal(stepFraction(0.5, 'PageDown'), 0.4);
  assert.equal(stepFraction(0.01, 'ArrowLeft'), 0);
  assert.equal(stepFraction(0.99, 'PageUp'), 1);
  assert.equal(stepFraction(0.37, 'Home'), 0);
  assert.equal(stepFraction(0.37, 'End'), 1);
  assert.equal(stepFraction(0.5, 'Enter'), null);
  assert.equal(stepFraction(0.5, 'a'), null);
  // Many small steps land on round values rather than drifting.
  let fraction = 0.5;
  for (let index = 0; index < 5; index++) fraction = stepFraction(fraction, 'ArrowRight');
  assert.equal(fraction, 0.6);
});

test('clips the right side to the right of the divider in map pane coordinates', () => {
  // A map that has not been panned: the pane's corner is the container's corner.
  const still = clipRect({ fraction: 0.5, width: 800, height: 600 });
  assert.deepEqual(still, { left: 400, right: 1600, top: -600, bottom: 1200 });
  // After panning 120 px right and 40 px down, the container's corner sits at (-120, -40) in the pane.
  const panned = clipRect({ fraction: 0.25, width: 800, height: 600, origin: { x: -120.4, y: -40.6 } });
  assert.deepEqual(panned, { left: 80, right: 1480, top: -641, bottom: 1159 });
  assert.equal(clipPolygon(panned), 'polygon(80px -641px, 1480px -641px, 1480px 1159px, 80px 1159px)');
  // The left side, if ever clipped, is the mirror image.
  assert.deepEqual(clipRect({ fraction: 0.25, width: 800, height: 600, side: 'left' }), { left: -800, right: 200, top: -600, bottom: 1200 });
  // At the edges the right side covers the whole map or nothing of it.
  assert.equal(clipRect({ fraction: 0, width: 800, height: 600 }).left, 0);
  assert.equal(clipRect({ fraction: 1, width: 800, height: 600 }).left, 800);
});
