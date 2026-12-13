import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendClueRanking, readClueRanking } from '../public/clue-ranking.js';

const ranking = [
  { name: 'c0', radius: 150, anchorBox: '0,-0.01,0.01,0.01' },
  { name: 'c1', radius: 300, anchorBox: '0,-0.02,0.02,0.02' }
];
const point = (id, lat, lon) => ({ type: 'node', id, lat, lon });
const count = total => ({ type: 'count', tags: { total: String(total) } });
const close = point(1, 0.0001, 0.0001);
const distant = point(2, 0.0008, 0.0008);
const roundabout = point(10, 0, 0);
const river = { type: 'way', id: 20, geometry: [{ lat: -0.01, lon: 0 }, { lat: 0.01, lon: 0 }] };

test('adds count-marked geometry for near anchors that can score a hit', () => {
  const ql = '.hits out geom 1000;';
  assert.equal(appendClueRanking(ql), ql);
  const request = appendClueRanking(ql, ranking);
  assert.match(request, /\.hits out geom 1000;\nnwr\.c0\(around\.hits:150\)->\.score0;\n\.score0 out count;\n\.score0 out geom\(0,-0.01,0.01,0.01\) 1000;/);
  assert.match(request, /\.score1 out count;/);
});

test('scores both near clues and keeps the marked blocks out of results', () => {
  const response = { elements: [distant, close, count(1), roundabout, count(1), river] };
  const { result, scores, unavailable } = readClueRanking(response, ranking);
  assert.deepEqual(result.elements, [distant, close]);
  assert.equal(scores.size, 2);
  assert.equal(unavailable, false);
  assert.ok(scores.get('node/1') > scores.get('node/2'));
  const expected = 50 * (2 - Math.hypot(11.1195, 11.1195) / 150 - 11.1195 / 300);
  assert.ok(Math.abs(scores.get('node/1') - expected) < 0.01, 'uses the nearest point on the river segment');
});

test('retains candidate results when anchor counts are truncated', () => {
  const { result, scores, unavailable } = readClueRanking({ elements: [close, count(1001), roundabout] }, ranking);
  assert.deepEqual(result.elements, [close]);
  assert.equal(scores.size, 0);
  assert.equal(unavailable, true);
  const ordinary = { elements: [count(42)] };
  assert.equal(readClueRanking(ordinary).result, ordinary);
});

test('handles clipped gaps and an anchor across the antimeridian', () => {
  const clipped = { type: 'way', id: 21, geometry: [{ lat: 0, lon: 179.9994 }, null, { lat: 0, lon: -179.9994 }] };
  const hit = point(3, 0, 179.9999);
  const { scores } = readClueRanking({ elements: [hit, count(1), clipped] }, [{ radius: 150 }]);
  assert.ok(scores.get('node/3') > 60 && scores.get('node/3') < 65);
  const wrapped = readClueRanking({ elements: [hit, count(1), point(22, 0, -179.99995)] }, [{ radius: 150 }]);
  assert.ok(wrapped.scores.get('node/3') > 88);
});
