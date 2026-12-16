import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addDays, defaultFireSensor, describeFireView, fireAttribution, fireDay, fireSensors, fireTileUrl, nextFireLevel, sensorFor, utcDay, validDay
} from '../public/fire-layer.js';

const now = new Date('2026-12-16T03:00:00Z');

test('catalog names the three GIBS thermal anomaly layers and no key', () => {
  assert.deepEqual(fireSensors.map(sensor => sensor.layer), [
    'VIIRS_NOAA20_Thermal_Anomalies_375m_All',
    'VIIRS_SNPP_Thermal_Anomalies_375m_All',
    'MODIS_Combined_Thermal_Anomalies_All'
  ]);
  assert.equal(defaultFireSensor, 'viirs-noaa20');
  assert.deepEqual(sensorFor('modis').levels, [9]);
  assert.equal(sensorFor('nope').id, 'viirs-noaa20');
  assert.match(fireAttribution, /^Fire data: .*NASA FIRMS.* via .*GIBS/);
  for (const sensor of fireSensors) {
    assert.doesNotMatch(fireTileUrl(sensor.id, '2026-08-01'), /key|token/i);
  }
});

test('builds keyless GIBS WMTS tile templates for a sensor, day and level', () => {
  assert.equal(
    fireTileUrl('viirs-noaa20', '2026-08-01'),
    'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_Thermal_Anomalies_375m_All/default/2026-08-01/GoogleMapsCompatible_Level9/{z}/{y}/{x}.png'
  );
  assert.equal(
    fireTileUrl('viirs-snpp', '2020-09-10', 11),
    'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_SNPP_Thermal_Anomalies_375m_All/default/2020-09-10/GoogleMapsCompatible_Level11/{z}/{y}/{x}.png'
  );
  assert.equal(
    fireTileUrl('modis', ' 2015-07-04 '),
    'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Combined_Thermal_Anomalies_All/default/2015-07-04/GoogleMapsCompatible_Level9/{z}/{y}/{x}.png'
  );
  assert.throws(() => fireTileUrl('modis', '2015-02-30'), /valid day/);
  assert.throws(() => fireTileUrl('modis', '2015-07-04', 11), /Level11/);
});

test('falls back from Level9 to Level11 for VIIRS only, and only once', () => {
  assert.equal(nextFireLevel('viirs-noaa20', 9), 11);
  assert.equal(nextFireLevel('viirs-snpp', 11), null);
  assert.equal(nextFireLevel('modis', 9), null);
  assert.equal(nextFireLevel('modis', 7), null);
});

test('validates and shifts UTC days', () => {
  assert.equal(validDay('2024-02-29'), '2024-02-29');
  assert.equal(validDay('2023-02-29'), null);
  assert.equal(validDay('yesterday'), null);
  assert.equal(validDay(null), null);
  assert.equal(utcDay(now), '2026-12-16');
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
  assert.equal(addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(addDays('bad', 1), null);
});

test('follows the time machine date, or shows yesterday when it is off', () => {
  assert.equal(fireDay({ choice: 'follow', timeMachineDay: '2019-11-20', now }), '2019-11-20');
  assert.equal(fireDay({ choice: 'follow', timeMachineDay: null, now }), '2026-12-15');
  assert.equal(fireDay({ choice: 'follow', timeMachineDay: 'garbage', now }), '2026-12-15');
  assert.equal(fireDay({ now }), '2026-12-15');
});

test('picks today or yesterday by UTC day, and never a future day', () => {
  assert.equal(fireDay({ choice: 'today', timeMachineDay: '2019-11-20', now }), '2026-12-16');
  assert.equal(fireDay({ choice: 'yesterday', timeMachineDay: '2019-11-20', now }), '2026-12-15');
  // 23:30 in New York on Dec 15 is already Dec 16 UTC.
  assert.equal(fireDay({ choice: 'today', now: new Date('2026-12-15T23:30:00-05:00') }), '2026-12-16');
  assert.equal(fireDay({ choice: 'follow', timeMachineDay: '2027-01-05', now }), '2026-12-16');
});

test('describes one day of one sensor, a partial today, and days before launch', () => {
  assert.equal(
    describeFireView('viirs-snpp', '2026-12-15', { now }),
    'VIIRS Suomi NPP detections on 2026-12-15 (UTC day), 375 m pixels.'
  );
  assert.equal(
    describeFireView('modis', '2026-12-16', { now, formatDay: day => `[${day}]` }),
    'MODIS Terra + Aqua detections on [2026-12-16] (UTC day, still filling in), 1 km pixels.'
  );
  assert.equal(
    describeFireView('viirs-noaa20', '2015-06-01', { now }),
    'No VIIRS NOAA-20 detections before its launch on 2017-11-18.'
  );
  assert.equal(describeFireView('modis', 'nope', { now }), '');
});
