import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  azimuthDelta, bearingBetween, castRay, computeSkyline, createTileSampler, elevationAngle, horizonLines, labelPeaks,
  layoutLabels, normalizeAzimuth, parseElevation, parseSkylineSettings, peakQuery, peaksFromOverpass, planSkyline,
  ridgeAt, skylineAt, skylineBands, skylineLimits, stepPlan, sunOverTerrain, sunPathSegments, sunTrack, visiblePeaks
} from '../public/skyline.js';
import { createTerrainSource, curvatureDrop, distanceBetween, tileSize, worldLatLon } from '../public/terrain.js';
import { destinationPoint, localDayStart, sunPosition } from '../public/sun.js';

const read = path => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const observer = { lat: 45, lon: 7 };
const metersPerDegree = 111195;

// Ground height from a list of shapes: cones { lat, lon, height, radius } and north-south walls
// { lon, height, halfWidth } (a ridge), on flat ground at `base` meters.
function terrainOf(shapes, base = 0) {
  return (lat, lon) => {
    let height = base;
    for (const shape of shapes) {
      if (shape.spur) {
        // A thin wall running straight out from the viewpoint along a bearing, `halfWidth` meters to each side.
        const east = (lon - observer.lon) * metersPerDegree * Math.cos(observer.lat * Math.PI / 180);
        const north = (lat - observer.lat) * metersPerDegree;
        const angle = shape.bearing * Math.PI / 180;
        const along = east * Math.sin(angle) + north * Math.cos(angle);
        const across = Math.abs(east * Math.cos(angle) - north * Math.sin(angle));
        if (along >= shape.from && along <= shape.to && across <= shape.halfWidth) height = Math.max(height, base + shape.height);
      } else if (shape.radius) {
        const dx = (lon - shape.lon) * metersPerDegree * Math.cos(shape.lat * Math.PI / 180);
        const dy = (lat - shape.lat) * metersPerDegree;
        height = Math.max(height, base + shape.height * (1 - Math.hypot(dx, dy) / shape.radius));
      } else {
        const dx = Math.abs(lon - shape.lon) * metersPerDegree * Math.cos(lat * Math.PI / 180);
        height = Math.max(height, base + shape.height * (1 - dx / shape.halfWidth));
      }
    }
    return height;
  };
}

// An analytic sampler with a near pixel of about 13 m, like zoom 13 at 45°.
function analytic(shapes, base = 0) {
  const ground = terrainOf(shapes, base);
  const sample = (lat, lon) => ground(lat, lon);
  sample.nearMeters = () => 13.5;
  return sample;
}

const cone = (bearing, distance, height, radius = 2000) => ({ ...destinationPoint(observer.lat, observer.lon, bearing, distance), height, radius });

test('a cone mountain 10 km east stands at the expected elevation angle', () => {
  const sample = analytic([cone(90, 10000, 1000)]);
  const skyline = computeSkyline(sample, { observer, eyeHeight: 1.7, maxDistance: 20000 });
  const expected = Math.atan((1000 - curvatureDrop(10000) - 1.7) / 10000) * 180 / Math.PI;
  assert.equal(skyline.count, 1440);
  assert.ok(Math.abs(skylineAt(skyline, 90) - expected) < 0.1, `${skylineAt(skyline, 90)} vs ${expected}`);
  const ridge = ridgeAt(skyline, 90);
  assert.ok(Math.abs(ridge.distance - 10000) < 150, `ridge at ${ridge.distance} m`);
  assert.ok(distanceBetween(ridge, cone(90, 10000, 0)) < 150, 'the ridge point is the summit');
  // The other way the ground is flat, so the skyline is the sea-level-style horizon: slightly below level,
  // about 5 km away for an eye 1.7 m up with standard refraction.
  const flat = ridgeAt(skyline, 270);
  assert.ok(flat.angle < 0 && flat.angle > -0.06, `flat horizon ${flat.angle}`);
  assert.ok(Math.abs(flat.distance - 5000) < 400, `flat horizon at ${flat.distance} m`);
  // The cone is 2 km wide at its base and 10 km away, so it fills about ±11° of azimuth.
  assert.ok(skylineAt(skyline, 99) > 0.5);
  assert.ok(skylineAt(skyline, 102) <= 0.1);
});

test('Earth curvature makes a far peak lower than it would be on a flat Earth', () => {
  const sample = analytic([cone(180, 60000, 1000, 4000)]);
  const skyline = computeSkyline(sample, { observer, eyeHeight: 1.7, maxDistance: 80000 });
  const flatEarth = Math.atan((1000 - 1.7) / 60000) * 180 / Math.PI;
  const curved = elevationAngle(1000, 60000, 1.7);
  const angle = skylineAt(skyline, 180);
  assert.ok(Math.abs(angle - curved) < 0.08, `${angle} vs ${curved}`);
  assert.ok(flatEarth - angle > 0.2, 'about 246 m of drop at 60 km lowers it by more than 0.2°');
  // Without refraction the drop would be bigger still, so refraction is applied.
  assert.ok(curvatureDrop(60000) < 60000 ** 2 / (2 * 6371008.8));
});

test('a near ridge hides a far, taller peak behind it', () => {
  const ridge = { lon: destinationPoint(observer.lat, observer.lon, 90, 5000).lon, height: 300, halfWidth: 400 };
  const far = cone(90, 30000, 1000);
  const sample = analytic([ridge, far]);
  const skyline = computeSkyline(sample, { observer, eyeHeight: 1.7, maxDistance: 40000 });
  const point = ridgeAt(skyline, 90);
  assert.ok(Math.abs(point.distance - 5000) < 200, `the skyline is the ridge, ${point.distance} m away`);
  assert.ok(Math.abs(point.angle - elevationAngle(300, 5000, 1.7)) < 0.1);
  const peaks = [
    { id: 'node/1', name: 'Far Peak', kind: 'peak', lat: far.lat, lon: far.lon, ele: 1000, height: null },
    { id: 'node/2', name: 'Ridge Top', kind: 'peak', ...destinationPoint(observer.lat, observer.lon, 90, 5000), ele: 300, height: null }
  ];
  assert.deepEqual(visiblePeaks(skyline, peaks, { sample }).map(item => item.peak.name), ['Ridge Top']);
  // Without the ridge the far peak is the skyline, and it is labeled.
  const open = analytic([far]);
  const alone = computeSkyline(open, { observer, eyeHeight: 1.7, maxDistance: 40000 });
  const seen = visiblePeaks(alone, peaks.slice(0, 1), { sample: open });
  assert.deepEqual(seen.map(item => item.peak.name), ['Far Peak']);
  assert.ok(Math.abs(seen[0].azimuth - 90) < 0.01);
  assert.ok(Math.abs(seen[0].distance - 30000) < 5);
});

test('a peak between two rays is still checked for a ridge in front of it', () => {
  // A narrow spur at 3 km in front of a peak at 20 km, both on azimuth 45.1°, between the 45° and 45.25° rays.
  const peak = cone(45.1, 20000, 800, 1500);
  const spur = { spur: true, bearing: 45.1, from: 2900, to: 3100, halfWidth: 2.5, height: 200 };
  const sample = analytic([peak, spur]);
  const skyline = computeSkyline(sample, { observer, eyeHeight: 1.7, maxDistance: 30000 });
  const peaks = [{ id: 'node/3', name: 'Behind', kind: 'peak', lat: peak.lat, lon: peak.lon, ele: 800, height: null }];
  // The rays pass 5 m and 8 m either side of the 5 m wide spur, so on the skyline alone the peak looks visible...
  assert.equal(visiblePeaks(skyline, peaks).length, 1);
  // ...but a ray cast at the peak's own azimuth finds the spur in front of it.
  assert.equal(visiblePeaks(skyline, peaks, { sample }).length, 0);
});

test('towers and masts stand on the ground and peaks without a height use the terrain', () => {
  const hill = cone(0, 8000, 400);
  const sample = analytic([hill]);
  const skyline = computeSkyline(sample, { observer, eyeHeight: 1.7, maxDistance: 20000 });
  const tower = { id: 'node/4', name: 'Hill mast', kind: 'mast', lat: hill.lat, lon: hill.lon, ele: null, height: 120 };
  const bare = { id: 'node/5', name: 'Hill', kind: 'peak', lat: hill.lat, lon: hill.lon, ele: null, height: null };
  const [mast, summit] = [visiblePeaks(skyline, [tower], { sample })[0], visiblePeaks(skyline, [bare], { sample })[0]];
  assert.ok(Math.abs(mast.elevation - 520) < 1);
  assert.ok(Math.abs(summit.elevation - 400) < 1);
  assert.ok(mast.angle > summit.angle);
  // Without a sampler a peak with no height cannot be placed.
  assert.equal(visiblePeaks(skyline, [bare]).length, 0);
});

test('azimuths wrap across north', () => {
  assert.equal(normalizeAzimuth(-90), 270);
  assert.equal(normalizeAzimuth(360), 0);
  assert.equal(normalizeAzimuth(725), 5);
  assert.equal(azimuthDelta(1, 359), 2);
  assert.equal(azimuthDelta(359, 1), -2);
  assert.equal(azimuthDelta(180, 0), 180);
  assert.ok(Math.abs(bearingBetween(observer, destinationPoint(observer.lat, observer.lon, 359.5, 10000)) - 359.5) < 1e-6);
  assert.ok(Math.abs(bearingBetween(observer, destinationPoint(observer.lat, observer.lon, 0.5, 10000)) - 0.5) < 1e-6);
  // Interpolation between the last ray (359.75°) and the first (0°).
  const angles = new Float32Array(1440);
  angles[1439] = 1;
  angles[0] = 3;
  const skyline = { step: 0.25, count: 1440, angles };
  assert.ok(Math.abs(skylineAt(skyline, 359.875) - 2) < 1e-6);
  assert.ok(Math.abs(skylineAt(skyline, -0.125) - 2) < 1e-6);
  assert.equal(skylineAt(skyline, 360), 3);
  assert.equal(skylineAt(skyline, 720.25), 0);
  // A cone straddling north shows on both sides of 0°.
  const sample = analytic([cone(0, 10000, 1000)]);
  const north = computeSkyline(sample, { observer, eyeHeight: 1.7, maxDistance: 15000 });
  assert.ok(Math.abs(skylineAt(north, 358) - skylineAt(north, 2)) < 0.05);
  assert.ok(skylineAt(north, 359.9) > 5);
});

test('labels across north keep their order and the highest wins where labels would overlap', () => {
  const sighting = (name, azimuth, elevation, kind = 'peak') => ({ peak: { name, kind, height: null }, azimuth, angle: 1, distance: 12000, elevation });
  const sightings = [sighting('West of north', 358, 1200), sighting('East of north', 2, 1500), sighting('Behind me', 180, 3000)];
  const placed = labelPeaks(sightings, { center: 0, fov: 60, pxPerDegree: 40, rows: 1 });
  assert.deepEqual(placed.map(item => item.name), ['West of north', 'East of north']);
  assert.ok(placed[0].x < placed[1].x);
  assert.equal(placed[0].x, 28 * 40);
  // Squeezed into 4 px per degree they overlap, and with one row only the higher keeps its label.
  const tight = labelPeaks(sightings, { center: 0, fov: 60, pxPerDegree: 4, rows: 1 });
  assert.deepEqual(tight.map(item => item.name), ['East of north']);
  // With two rows both fit, the lower one moved up a row.
  const stacked = labelPeaks(sightings, { center: 0, fov: 60, pxPerDegree: 4, rows: 2 });
  assert.deepEqual(stacked.map(item => [item.name, item.row]), [['West of north', 1], ['East of north', 0]]);
  // A tower loses to any peak.
  const mixed = labelPeaks([sighting('Mast', 1, 5000, 'mast'), sighting('Small hill', 1.5, 300)], { center: 0, fov: 60, pxPerDegree: 4, rows: 1 });
  assert.deepEqual(mixed.map(item => item.name), ['Small hill']);
  // A full circle shows everything.
  assert.equal(labelPeaks(sightings, { center: 0, fov: 360, pxPerDegree: 4, rows: 3 }).length, 3);
});

test('layoutLabels drops what cannot fit and keeps a gap', () => {
  const items = [{ x: 100, width: 60, priority: 1 }, { x: 150, width: 60, priority: 2 }, { x: 300, width: 60, priority: 0 }];
  assert.deepEqual(layoutLabels(items, { rows: 1, gap: 6 }).map(item => item.x), [150, 300]);
  assert.deepEqual(layoutLabels(items, { rows: 2, gap: 6 }).map(item => [item.x, item.row]), [[100, 1], [150, 0], [300, 0]]);
  // Exactly the gap apart still fits.
  assert.equal(layoutLabels([{ x: 0, width: 10, priority: 1 }, { x: 16, width: 10, priority: 0 }], { rows: 1, gap: 6 }).length, 2);
  assert.equal(layoutLabels([{ x: 0, width: 10, priority: 1 }, { x: 15, width: 10, priority: 0 }], { rows: 1, gap: 6 }).length, 1);
});

test('the panel reads its fields', () => {
  assert.deepEqual(parseSkylineSettings({ eye: '1.7', distance: '40', fov: '90', exaggeration: '1' }), {
    eyeHeight: 1.7, maxDistance: 40000, fov: 90, exaggeration: 1, model: 'ground', shortened: false
  });
  assert.equal(parseSkylineSettings({ eye: ' 0 ', distance: '100', fov: '360', exaggeration: '3' }).maxDistance, 100000);
  const surface = parseSkylineSettings({ eye: '2', distance: '60', fov: '60', model: 'surface' });
  assert.equal(surface.maxDistance, skylineLimits.surfaceMaxDistance);
  assert.equal(surface.shortened, true);
  assert.equal(parseSkylineSettings({ eye: '2', distance: '20', fov: '60', model: 'surface' }).shortened, false);
  for (const eye of ['', '-1', '1001', 'abc', '1e9']) {
    assert.throws(() => parseSkylineSettings({ eye, distance: '40', fov: '90' }), /Eye height/, eye);
  }
  for (const distance of ['', '0', '4', '101', 'far']) {
    assert.throws(() => parseSkylineSettings({ eye: '1.7', distance, fov: '90' }), /distance/, distance);
  }
  assert.throws(() => parseSkylineSettings({ eye: '1.7', distance: '40', fov: '45' }), /field of view/);
  assert.throws(() => parseSkylineSettings({ eye: '1.7', distance: '40', fov: '90', exaggeration: '10' }), /vertical scale/);
});

test('summit heights are read from ele tags', () => {
  assert.equal(parseElevation('1234'), 1234);
  assert.equal(parseElevation('1234.5 m'), 1234.5);
  assert.equal(parseElevation('4478m'), 4478);
  assert.equal(parseElevation('4,478'), 4478);
  assert.ok(Math.abs(parseElevation('14505 ft') - 4421.1) < 0.1);
  for (const junk of ['', 'high', '1234;1240', '~1200', '99999', null, undefined]) assert.equal(parseElevation(junk), null, String(junk));
});

test('peaks come from named Overpass nodes, and towers need a height', () => {
  const payload = {
    elements: [
      { type: 'node', id: 1, lat: 46, lon: 7, tags: { natural: 'peak', name: 'Mönch', ele: '4107' } },
      { type: 'node', id: 1, lat: 46, lon: 7, tags: { natural: 'peak', name: 'Mönch', ele: '4107' } },
      { type: 'node', id: 2, lat: 46.1, lon: 7, tags: { natural: 'volcano', name: 'Old cone' } },
      { type: 'node', id: 3, lat: 46.2, lon: 7, tags: { natural: 'peak' } },
      { type: 'node', id: 4, lat: 46.3, lon: 7, tags: { man_made: 'mast', height: '210 m' } },
      { type: 'node', id: 5, lat: 46.4, lon: 7, tags: { man_made: 'tower', name: 'Lookout' } },
      { type: 'way', id: 6, tags: { natural: 'peak', name: 'Not a node' } }
    ]
  };
  assert.deepEqual(peaksFromOverpass(payload), [
    { id: 'node/1', name: 'Mönch', kind: 'peak', lat: 46, lon: 7, ele: 4107, height: null },
    { id: 'node/2', name: 'Old cone', kind: 'volcano', lat: 46.1, lon: 7, ele: null, height: null },
    { id: 'node/4', name: 'Mast', kind: 'mast', lat: 46.3, lon: 7, ele: null, height: 210 }
  ]);
  assert.deepEqual(peaksFromOverpass(null), []);
});

test('the peak query asks for named peaks in a box around the viewpoint, split at the antimeridian', () => {
  const text = peakQuery({ lat: 45, lon: 7 }, 40000);
  assert.match(text, /^\[out:json\]/);
  assert.match(text, /node\["natural"~"\^\(peak\|volcano\)\$"\]\["name"\]\(44\.64\d+,6\.49\d+,45\.35\d+,7\.50\d+\)\(around:40000,45\.00000,7\.00000\);/);
  assert.ok(!text.includes('man_made'));
  assert.match(text, /out body qt 4000;$/);
  assert.match(peakQuery({ lat: 45, lon: 7 }, 40000, { structures: true }), /node\["man_made"~"\^\(tower\|mast\)\$"\]\["height"\]/);
  const wrapped = peakQuery({ lat: -17, lon: 179.9 }, 50000);
  assert.equal((wrapped.match(/node\["natural"/g) ?? []).length, 2);
  assert.match(wrapped, /,180\.00000\)\(around:50000,-17\.00000,179\.90000\);/);
  assert.match(wrapped, /,-180\.00000,/);
});

test('far rings are read from coarser tiles, and one panorama stays under the tile cap', () => {
  const bands = skylineBands(45, 100000);
  assert.equal(bands[0].inner, 0);
  assert.equal(bands.at(-1).outer, 100000);
  for (let index = 1; index < bands.length; index++) {
    assert.equal(bands[index].inner, bands[index - 1].outer);
    assert.equal(bands[index].zoom, bands[index - 1].zoom - 1);
  }
  assert.equal(bands[0].zoom, skylineLimits.nearZoom);
  for (const lat of [0, 30, 45, 60, 75]) {
    const plan = planSkyline({ lat, lon: 7 }, 100000);
    assert.ok(plan.tiles.length <= skylineLimits.maxTiles, `${lat}°: ${plan.tiles.length} tiles`);
    assert.ok(plan.tiles.length >= 20);
  }
  // A tight cap reads the ground more coarsely rather than failing...
  const coarse = planSkyline(observer, 100000, { maxTiles: 50 });
  assert.ok(coarse.tiles.length <= 50);
  assert.ok(coarse.detail > 1 || coarse.nearZoom < skylineLimits.nearZoom);
  // ...until it cannot.
  assert.throws(() => planSkyline(observer, 100000, { maxTiles: 3 }), /too many terrain tiles/);
  assert.throws(() => planSkyline({ lat: 86, lon: 0 }, 10000), /84°/);
});

// A synthetic elevation source: 256 × 256 height tiles with a cone mountain, through the same tile
// loader and cache the line of sight tool uses.
function coneTiles(center, height, radius) {
  const requested = [];
  const loadTile = async (zoom, x, y) => {
    requested.push(`${zoom}/${x}/${y}`);
    const values = new Float32Array(tileSize * tileSize);
    const scale = metersPerDegree * Math.cos(center.lat * Math.PI / 180);
    for (let row = 0; row < tileSize; row++) {
      const { lat } = worldLatLon(x * tileSize, y * tileSize + row + 0.5, zoom);
      const dy = (lat - center.lat) * metersPerDegree;
      for (let column = 0; column < tileSize; column++) {
        const { lon } = worldLatLon(x * tileSize + column + 0.5, 0, zoom);
        const dx = (lon - center.lon) * scale;
        values[row * tileSize + column] = 120 + Math.max(0, height * (1 - Math.hypot(dx, dy) / radius));
      }
    }
    return values;
  };
  return { source: createTerrainSource(loadTile, { elevations: true, cacheSize: 400 }), requested };
}

test('the panorama runs on loaded terrain tiles and finds the mountain in them', async () => {
  const peak = cone(135, 8000, 900, 1500);
  const { source, requested } = coneTiles(peak, 900, 1500);
  const plan = planSkyline(observer, 15000);
  const tiles = new Map();
  await Promise.all(plan.tiles.map(async tile => tiles.set(`${tile.zoom}/${tile.x}/${tile.y}`, await source.tile(tile.zoom, tile.x, tile.y))));
  assert.equal(requested.length, plan.tiles.length);
  const sample = createTileSampler(plan.bands, tiles);
  assert.ok(Math.abs(sample(observer.lat, observer.lon, 0) - 120) < 0.01);
  const skyline = computeSkyline(sample, { observer, eyeHeight: 10, maxDistance: 15000, detail: plan.detail });
  assert.equal(skyline.missingShare, 0, 'every sample found a loaded tile');
  assert.equal(skyline.ground, 120);
  const expected = elevationAngle(1020, 8000, 130);
  assert.ok(Math.abs(skylineAt(skyline, 135) - expected) < 0.15, `${skylineAt(skyline, 135)} vs ${expected}`);
  // A missing tile leaves gaps, not wrong heights.
  const holes = new Map([...tiles].slice(1));
  const partial = computeSkyline(createTileSampler(plan.bands, holes), { observer, eyeHeight: 10, maxDistance: 15000 });
  assert.ok(partial.missingShare > 0);
  const peaks = [{ id: 'node/9', name: 'Synthetic', kind: 'peak', lat: peak.lat, lon: peak.lon, ele: 1020, height: null }];
  const [seen] = visiblePeaks(skyline, peaks, { sample });
  assert.equal(seen.peak.name, 'Synthetic');
  assert.ok(Math.abs(seen.azimuth - 135) < 0.01);
});

test('rays step farther apart with distance and record nearer ridges separately', () => {
  const sample = analytic([cone(90, 3000, 200, 800), cone(90, 25000, 2000, 3000)]);
  const plan = stepPlan(observer.lat, sample);
  assert.equal(plan.minStep, 13.5);
  const ray = castRay(sample, observer, 90, { eye: 1.7, from: plan.start, to: 40000, minStep: plan.minStep, factor: plan.factor, thresholds: [5000, 20000] });
  assert.ok(ray.samples < 1500, `${ray.samples} samples`);
  // Within 5 km and 20 km the near hill is the horizon; beyond, the big mountain.
  assert.ok(Math.abs(ray.layers[0] - elevationAngle(200, 3000, 1.7)) < 0.1);
  assert.equal(ray.layers[0], ray.layers[1]);
  assert.ok(Math.abs(ray.angle - elevationAngle(2000, 25000, 1.7)) < 0.1);
  assert.ok(ray.angle > ray.layers[1]);
});

test('the horizon on the map breaks where the skyline jumps to another range', () => {
  const sample = analytic([cone(90, 10000, 1000)]);
  const skyline = computeSkyline(sample, { observer, eyeHeight: 1.7, maxDistance: 20000, step: 1 });
  const lines = horizonLines(skyline);
  assert.ok(lines.length >= 2, 'the mountain and the flat horizon are separate lines');
  const points = lines.flat().length;
  assert.ok(points >= 355 && points <= 362, `${points} points`);
  for (const line of lines) for (const [lat, lon] of line) assert.ok(Number.isFinite(lat) && Number.isFinite(lon));
});

test('the sun clears a high skyline later than it rises over a flat one', () => {
  const flat = { step: 1, count: 360, angles: new Float32Array(360).fill(-0.5) };
  const walled = { step: 1, count: 360, angles: new Float32Array(360).fill(8) };
  const place = { lat: 46.5, lon: 8 };
  const dayStart = localDayStart('2026-12-21', 60);
  const track = sunTrack(dayStart, place, sunPosition, { stepMinutes: 2 });
  assert.equal(track.length, 721);
  const open = sunOverTerrain(track, flat);
  const deep = sunOverTerrain(track, walled);
  assert.ok(open.appears && deep.appears && deep.appears > open.appears + 30 * 60000, 'an 8° wall delays sunrise by more than half an hour');
  assert.ok(deep.disappears < open.disappears);
  // At 08:00 local time on the winter solstice the sun is still down at this latitude.
  const local = time => (time - dayStart) / 60000;
  assert.ok(local(open.appears) > 7.5 * 60 && local(open.appears) < 8.5 * 60);
  // A wall higher than the noon sun hides it all day.
  const canyon = { step: 1, count: 360, angles: new Float32Array(360).fill(40) };
  assert.equal(sunOverTerrain(track, canyon).never, true);
  const segments = sunPathSegments(track);
  assert.equal(segments.length, 1);
  assert.ok(segments[0].every(point => point.elevation >= -2));
});

test('the sun path splits where it wraps past north', () => {
  const track = [350, 355, 359, 2, 6].map((azimuth, index) => ({ time: index, azimuth, elevation: 5 }));
  assert.deepEqual(sunPathSegments(track).map(segment => segment.map(point => point.azimuth)), [[350, 355, 359], [2, 6]]);
});

test('the Skyline panorama is a Map tools item wired like the other click tools', () => {
  const html = read('index.html');
  const analyze = html.slice(html.indexOf('id="map-tools-analyze"'), html.indexOf('id="map-tools-display"'));
  assert.match(analyze, /<button id="skyline-toggle"[^>]*aria-pressed="false"[^>]*aria-controls="skyline-panel"/);
  assert.match(html, /<section class="sight-panel skyline-panel" id="skyline-panel"[^>]*hidden>/);
  assert.match(html, /<div class="skyline-strip" id="skyline-strip" hidden>/);
  // Every field the tool looks up is in the page.
  const tool = read('skyline-tool.js');
  const names = new Set([...tool.matchAll(/(?:byName|inStrip)\('([\w-]+)'\)/g)].map(match => match[1]));
  assert.ok(names.size > 15);
  for (const name of names) assert.ok(html.includes(`data-skyline="${name}"`), `data-skyline="${name}" is in index.html`);
  // The photo is read locally: no upload, no fetch to anywhere but its own object URL.
  assert.ok(tool.includes('URL.createObjectURL(file)'));
  assert.ok(!/fetch\((?!url\))/.test(tool), 'the tool fetches nothing but the clue photo object URL');
  // Colors come from the theme: no hex or rgb colors in the tool or its styles.
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(/i.test(tool));
  const css = read('styles.css');
  const rules = css.split('\n').filter(line => /skyline/.test(line));
  assert.ok(rules.length > 20);
  for (const rule of rules) assert.ok(!/#[0-9a-f]{3,8}\b(?![\w-])|rgba?\(/i.test(rule.replace(/#map\b|#skyline[\w-]*/g, '')), rule);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{\.skyline-strip\{animation:none\}\}/);
  const app = read('app.js');
  assert.match(app, /createSkylineTool\(\{/);
  assert.match(app, /onActivate: \(\) => \{ sight\.close\(\); sun\.close\(\); measure\.setActive\(false\); \}/);
  assert.match(tool, /classList\.toggle\('skyline-active'/);
  assert.match(readFileSync(new URL('../README.md', import.meta.url), 'utf8'), /## Skyline panorama/);
});
