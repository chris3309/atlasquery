import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampDay, gibsAttribution, gibsDay, gibsLayer, gibsLayers, gibsTileUrl, latestDay, readDay, utcDay } from '../public/gibs.js';

const modis = gibsLayer('MODIS_Terra_CorrectedReflectance_TrueColor');
const viirs = gibsLayer('VIIRS_SNPP_CorrectedReflectance_TrueColor');
// 01:30 on December 16 in UTC, which is still December 15 in the Americas.
const now = new Date('2026-12-16T01:30:00Z');

test('lists MODIS Terra and VIIRS SNPP true color with their first days and zoom 9 tiles', () => {
  assert.deepEqual(gibsLayers.map(layer => [layer.id, layer.start, layer.maxNativeZoom]), [
    ['MODIS_Terra_CorrectedReflectance_TrueColor', '2000-02-24', 9],
    ['VIIRS_SNPP_CorrectedReflectance_TrueColor', '2015-11-24', 9]
  ]);
  assert.equal(gibsLayer('unknown'), modis);
  assert.equal(gibsLayer(undefined), modis);
});

test('formats days in UTC and treats yesterday as the newest day', () => {
  assert.equal(utcDay(new Date('2026-12-15T23:59:59-06:00')), '2026-12-16');
  assert.equal(utcDay(Date.UTC(2024, 1, 29)), '2024-02-29');
  assert.equal(latestDay(now), '2026-12-15');
  assert.equal(latestDay(new Date('2026-03-01T00:00:00Z')), '2026-02-28');
  assert.equal(latestDay(new Date('2028-03-01T12:00:00Z')), '2028-02-29');
});

test('accepts only real calendar days', () => {
  assert.equal(readDay('2024-02-29'), '2024-02-29');
  assert.equal(readDay(' 2020-01-05 '), '2020-01-05');
  assert.equal(readDay('2023-02-29'), null);
  assert.equal(readDay('2023-13-01'), null);
  assert.equal(readDay('2023-1-01'), null);
  assert.equal(readDay(''), null);
  assert.equal(readDay(null), null);
});

test('clamps a day to the layer start and to yesterday', () => {
  assert.deepEqual(clampDay(modis, '2010-06-01', now), { day: '2010-06-01', clamped: null });
  assert.deepEqual(clampDay(modis, '1999-12-31', now), { day: '2000-02-24', clamped: 'start' });
  assert.deepEqual(clampDay(viirs, '2010-06-01', now), { day: '2015-11-24', clamped: 'start' });
  assert.deepEqual(clampDay(viirs, '2015-11-24', now), { day: '2015-11-24', clamped: null });
  assert.deepEqual(clampDay(modis, '2026-12-16', now), { day: '2026-12-15', clamped: 'end' });
  assert.deepEqual(clampDay(modis, '2030-01-01', now), { day: '2026-12-15', clamped: 'end' });
  assert.deepEqual(clampDay(modis, 'not a day', now), { day: '2026-12-15', clamped: null });
  assert.deepEqual(clampDay(modis, null, now), { day: '2026-12-15', clamped: null });
});

test('follows the time machine, or yesterday when it is off, or uses the picked day', () => {
  assert.equal(gibsDay(modis, { now }).day, '2026-12-15');
  assert.equal(gibsDay(modis, { timeMachineDay: '2018-07-04', pickedDay: '2001-01-01', now }).day, '2018-07-04');
  assert.equal(gibsDay(viirs, { timeMachineDay: '2013-05-01', now }).day, '2015-11-24');
  assert.equal(gibsDay(modis, { follow: false, timeMachineDay: '2018-07-04', pickedDay: '2001-01-01', now }).day, '2001-01-01');
  assert.equal(gibsDay(modis, { follow: false, pickedDay: '', now }).day, '2026-12-15');
});

test('builds the GIBS WMTS tile template for a layer and day', () => {
  assert.equal(gibsTileUrl(modis, '2026-12-15'),
    'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/2026-12-15/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg');
  assert.equal(gibsTileUrl(viirs, '2016-01-02'),
    'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_SNPP_CorrectedReflectance_TrueColor/default/2016-01-02/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg');
  assert.throws(() => gibsTileUrl(modis, '2016-02-30'), /YYYY-MM-DD/);
});

test('credits NASA EOSDIS GIBS with a link', () => {
  assert.match(gibsAttribution, /Imagery: <a href="https:\/\/www\.earthdata\.nasa\.gov\/gibs">NASA EOSDIS GIBS<\/a>/);
});
