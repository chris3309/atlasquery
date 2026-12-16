import assert from 'node:assert/strict';
import test from 'node:test';
import {
  badgeSize, buildClusterIndex, clusterLeaves, clusterPreference, countLabel, countPoints, ease, expansionZoom,
  flagKind, getClusters, isFlagged, longitudeRanges, nodeAt, nodeKey, spiderfyPositions, transitionPlan, visibleZoom
} from '../public/clustering.js';

const world = [-180, -85, 180, 85];

// A small deterministic pseudo-random generator so the fixtures are the same on every run.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function cityPoints(count, seed = 7) {
  const next = random(seed);
  return Array.from({ length: count }, (_, i) => ({
    lat: 38.6 + (next() - .5) * .4,
    lon: -90.2 + (next() - .5) * .5,
    flag: i % 5 === 0
  }));
}

function summary(nodes) {
  return nodes.map(node => [nodeKey(node), node.count, node.flagged, Number(node.lat.toFixed(9)), Number(node.lon.toFixed(9))]);
}

test('every zoom level keeps every point exactly once', () => {
  const points = cityPoints(2000);
  const index = buildClusterIndex(points);
  for (let zoom = 0; zoom <= 20; zoom++) {
    const nodes = getClusters(index, world, zoom);
    assert.equal(countPoints(nodes), points.length, `zoom ${zoom}`);
    const leaves = nodes.flatMap(clusterLeaves).sort((a, b) => a - b);
    assert.deepEqual(leaves, points.map((_, i) => i), `zoom ${zoom}`);
    assert.equal(nodes.reduce((sum, node) => sum + node.flagged, 0), points.filter(point => point.flag).length);
  }
  assert.equal(getClusters(index, world, 0).length, 1);
  assert.equal(getClusters(index, world, 20).length, points.length);
});

test('building twice gives the same clusters', () => {
  const points = cityPoints(1500, 11);
  const a = buildClusterIndex(points);
  const b = buildClusterIndex(points.map(point => ({ ...point })));
  for (const zoom of [3, 9, 12, 14, 17, 19]) {
    assert.deepEqual(summary(getClusters(a, world, zoom)), summary(getClusters(b, world, zoom)));
  }
});

test('cluster bounds contain their points and the cluster sits inside them', () => {
  const points = cityPoints(800, 3);
  const index = buildClusterIndex(points);
  for (const zoom of [8, 11, 13, 15]) {
    for (const node of getClusters(index, world, zoom)) {
      for (const leaf of clusterLeaves(node)) {
        assert.ok(points[leaf].lat >= node.south && points[leaf].lat <= node.north);
        assert.ok(points[leaf].lon >= node.west && points[leaf].lon <= node.east);
      }
      assert.ok(node.lat >= node.south - 1e-9 && node.lat <= node.north + 1e-9);
      assert.ok(node.lon >= node.west - 1e-9 && node.lon <= node.east + 1e-9);
    }
  }
});

test('a view returns only what is inside it', () => {
  const index = buildClusterIndex([
    { lat: 10, lon: 10 }, { lat: -10, lon: -10 }, { lat: 50, lon: 170 }, { lat: 50, lon: -175 }
  ]);
  assert.deepEqual(getClusters(index, [0, 0, 20, 20], 19).map(node => node.leaf), [0]);
  // A view across the antimeridian, as Leaflet reports it east of 180.
  assert.deepEqual(getClusters(index, [160, 40, 190, 60], 19).map(node => node.leaf).sort(), [2, 3]);
  assert.deepEqual(longitudeRanges(160, 190), [[160, 180], [-180, -170]]);
  assert.deepEqual(longitudeRanges(-200, -160), [[160, 180], [-180, -160]]);
  assert.deepEqual(longitudeRanges(-300, 300), [[-180, 180]]);
});

test('a cluster splits at its expansion zoom and each point shows alone from its visible zoom', () => {
  const points = cityPoints(600, 5);
  const index = buildClusterIndex(points);
  for (const node of getClusters(index, world, 10)) {
    if (node.leaf != null) continue;
    const zoom = expansionZoom(node);
    assert.ok(zoom > 10 && zoom <= 20);
    const parts = getClusters(index, world, zoom).filter(part => clusterLeaves(part).every(leaf => clusterLeaves(node).includes(leaf)));
    assert.ok(parts.length >= 2, 'splits into at least two parts');
    assert.equal(countPoints(parts), node.count);
  }
  for (let leaf = 0; leaf < points.length; leaf += 37) {
    const zoom = visibleZoom(index, leaf);
    assert.equal(nodeAt(index, leaf, zoom).leaf, leaf);
    if (zoom > 0) assert.notEqual(nodeAt(index, leaf, zoom - 1).leaf, leaf);
    assert.ok(clusterLeaves(nodeAt(index, leaf, 4)).includes(leaf));
  }
});

test('points at the same spot never split, so they need spreading out', () => {
  const index = buildClusterIndex([{ lat: 1, lon: 1 }, { lat: 1, lon: 1 }, { lat: 1, lon: 1 }]);
  const [node] = getClusters(index, world, 19);
  assert.equal(node.count, 3);
  assert.equal(expansionZoom(node), 20);
  assert.equal(visibleZoom(index, 0), 20);
});

test('invalid coordinates are left out without shifting leaf numbers', () => {
  const index = buildClusterIndex([{ lat: 1, lon: 1 }, { lat: NaN, lon: 2 }, { lat: 1.5, lon: 1.5 }]);
  assert.equal(index.size, 2);
  assert.deepEqual(getClusters(index, world, 20).map(node => node.leaf).sort(), [0, 2]);
  assert.equal(visibleZoom(index, 1), Infinity);
});

test('10,000 points build once and each view query is quick', () => {
  const points = cityPoints(10000, 9);
  let start = performance.now();
  const index = buildClusterIndex(points);
  const build = performance.now() - start;
  assert.ok(build < 3000, `built in ${build.toFixed(0)} ms`);
  start = performance.now();
  for (let zoom = 0; zoom <= 19; zoom++) getClusters(index, [-90.3, 38.5, -90.1, 38.7], zoom);
  const queries = performance.now() - start;
  assert.ok(queries < 400, `20 queries in ${queries.toFixed(0)} ms`);
});

test('transition plan sends split parts out of their cluster and merged parts into it', () => {
  const index = buildClusterIndex(cityPoints(400, 21));
  const before = getClusters(index, world, 11);
  const after = getClusters(index, world, 12);
  const zoomIn = transitionPlan(before, after);
  const beforeKeys = new Set(before.map(nodeKey));
  for (const { node, from } of zoomIn.enter) {
    assert.ok(from, `${nodeKey(node)} has an origin`);
    assert.ok(beforeKeys.has(nodeKey(from)));
    assert.ok(clusterLeaves(from).includes(clusterLeaves(node)[0]));
  }
  const zoomOut = transitionPlan(after, before);
  for (const { node, to } of zoomOut.leave) {
    assert.ok(to);
    assert.ok(clusterLeaves(to).includes(clusterLeaves(node)[0]));
  }
  assert.deepEqual(transitionPlan(before, before), { enter: [], leave: [] });
});

test('spiderfy places points on a circle, then a spiral, without overlap', () => {
  const circle = spiderfyPositions(6);
  assert.equal(circle.length, 6);
  const radii = circle.map(({ x, y }) => Math.hypot(x, y));
  for (const radius of radii) assert.ok(Math.abs(radius - radii[0]) < 1e-9);
  assert.ok(radii[0] >= 24);
  assert.ok(Math.abs(circle[0].x) < 1e-9 && circle[0].y < 0, 'starts at the top');
  assert.deepEqual(spiderfyPositions(6), circle);

  const spiral = spiderfyPositions(40);
  assert.equal(spiral.length, 40);
  for (let i = 0; i < spiral.length; i++) {
    for (let j = i + 1; j < spiral.length; j++) {
      assert.ok(Math.hypot(spiral[i].x - spiral[j].x, spiral[i].y - spiral[j].y) > 10, `${i} and ${j} apart`);
    }
  }
  const distances = spiral.map(({ x, y }) => Math.hypot(x, y));
  assert.ok(distances.every((distance, i) => i === 0 || distance > distances[i - 1]), 'spiral grows outward');
  assert.deepEqual(spiderfyPositions(0), []);
});

test('badge size and label grow with the count', () => {
  assert.equal(badgeSize(2), 32);
  assert.ok(badgeSize(100) > badgeSize(10));
  assert.ok(badgeSize(1e7) <= 64);
  assert.equal(countLabel(999), '999');
  assert.equal(countLabel(1000), '1k');
  assert.equal(countLabel(1250), '1.2k');
  assert.equal(countLabel(10400), '10k');
});

test('flags follow the time machine first, then clue fit', () => {
  assert.equal(flagKind({ scores: new Map([['node/1', 90]]), changes: new Map([['node/1', 'added']]) }), 'added');
  assert.equal(flagKind({ scores: new Map([['node/1', 90]]), changes: new Map() }), 'fit');
  assert.equal(flagKind({ scores: new Map(), changes: new Map() }), null);
  assert.equal(isFlagged('added', { change: 'added' }), true);
  assert.equal(isFlagged('added', { change: 'changed' }), false);
  assert.equal(isFlagged('fit', { score: 75 }), true);
  assert.equal(isFlagged('fit', { score: 74.9 }), false);
  assert.equal(isFlagged(null, { score: 99 }), false);
});

test('the preference defaults to on and the easing runs from 0 to 1', () => {
  assert.equal(clusterPreference(null), true);
  assert.equal(clusterPreference('on'), true);
  assert.equal(clusterPreference('off'), false);
  assert.equal(ease(0), 0);
  assert.equal(ease(1), 1);
  let last = 0;
  for (let t = .05; t < 1; t += .05) {
    const value = ease(t);
    assert.ok(value >= last && value <= 1);
    last = value;
  }
  assert.ok(ease(.3) > .6, 'fast start, gentle finish');
});
