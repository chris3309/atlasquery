import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareResults, countTotal, describeComparison, historyTimestamp, withHistoryDate } from '../public/time-machine.js';
import { compileQueryPlan } from '../public/query-plan.js';
import { prepareOverpassRequest } from '../public/query.js';

// The latest date allowed is the viewer's own day, so these checks run on UTC days.
process.env.TZ = 'UTC';
const today = new Date('2026-12-15T12:00:00Z');

test('reads a date from the date picker as midnight UTC', () => {
  assert.equal(historyTimestamp('2020-01-31', today), '2020-01-31T00:00:00Z');
  assert.equal(historyTimestamp(' 2012-09-13 ', today), '2012-09-13T00:00:00Z');
  assert.equal(historyTimestamp('2026-12-15', today), '2026-12-15T00:00:00Z');
});

test('rejects missing, impossible, future and pre-history dates', () => {
  assert.throws(() => historyTimestamp('', today), /Choose a date/);
  assert.throws(() => historyTimestamp('2021-02-30', today), /real calendar date/);
  assert.throws(() => historyTimestamp('2026-12-16', today), /in the past/);
  assert.throws(() => historyTimestamp('2012-09-12', today), /September 13, 2012/);
  assert.throws(() => historyTimestamp('2020-1-5', today), /Choose a date/);
});

const date = '2019-06-01T00:00:00Z';

test('adds a date setting to a prepared query', () => {
  const { query } = prepareOverpassRequest('node["amenity"="cafe"]({{bbox}});\nout geom;', [37, -123, 38, -122]);
  assert.equal(withHistoryDate(query, date), '[out:json][date:"2019-06-01T00:00:00Z"];node["amenity"="cafe"](37.000000,-123.000000,38.000000,-122.000000);\nout geom;');
  assert.equal(withHistoryDate('// cafes\n[out:json][timeout:20];\nnode;out;', date), '// cafes\n[out:json][timeout:20][date:"2019-06-01T00:00:00Z"];\nnode;out;');
  assert.equal(withHistoryDate('node;out;', date), '[date:"2019-06-01T00:00:00Z"];node;out;');
});

test('replaces an existing date and refuses diff queries', () => {
  assert.equal(withHistoryDate('[out:json][date:"2015-01-01T00:00:00Z"][timeout:9];node;out;', date),
    '[out:json][timeout:9][date:"2019-06-01T00:00:00Z"];node;out;');
  assert.throws(() => withHistoryDate('[out:json][adiff:"2015-01-01T00:00:00Z"];node;out;', date), /diff/);
  assert.throws(() => withHistoryDate('[out:json];node;out;', '2019-06-01'), /Choose a date/);
});

test('dates a compiled clue search ahead of its first statement', () => {
  const plan = {
    scope: 'viewport', place: null, nearby: null, output: 'geom', limit: null,
    targets: [{ type: 'nwr', filters: [{ key: 'amenity', op: 'equals', value: 'cafe', end: null }] }],
    constraints: [{ anchors: [{ type: 'way', filters: [{ key: 'waterway', op: 'equals', value: 'river', end: null }] }], distance: 200, unit: 'm', mode: 'near' }]
  };
  const { query } = prepareOverpassRequest(compileQueryPlan(plan, [37, -123, 37.1, -122.9]).query, [37, -123, 37.1, -122.9]);
  const dated = withHistoryDate(query, date);
  assert.match(dated, /^\[out:json\]\[timeout:20\]\[date:"2019-06-01T00:00:00Z"\];\nway\["waterway"="river"\]/);
});

const node = (id, tags, lat = 1, lon = 2) => ({ type: 'node', id, lat, lon, tags });

test('marks results added, gone, changed and the same', () => {
  const past = { elements: [node(1, { name: 'A' }), node(2, { name: 'B' }), node(3, { name: 'C', amenity: 'cafe' }), node(4, { amenity: 'cafe', name: 'D' })] };
  const now = { elements: [node(1, { name: 'A' }), node(3, { name: 'C', amenity: 'bar' }), node(4, { name: 'D', amenity: 'cafe' }, 1.5), node(5, { name: 'E' })] };
  const { elements, changes, counts, countOnly } = compareResults(past, now);
  assert.equal(countOnly, false);
  assert.deepEqual(elements.map(item => item.id), [1, 3, 4, 5, 2]);
  assert.deepEqual([...changes], [['node/1', 'unchanged'], ['node/3', 'changed'], ['node/4', 'changed'], ['node/5', 'added'], ['node/2', 'removed']]);
  assert.deepEqual(counts, { added: 1, removed: 1, changed: 2, unchanged: 1 });
  assert.equal(elements.at(-1), past.elements[1]);
  assert.equal(describeComparison({ countOnly, counts }, '2019-06-01').replace(/Since [^:]+/, 'Since X'),
    'Since X: 1 added, 1 gone or no longer matching, 2 changed, 1 the same.');
});

test('tag order does not count as a change, and geometry does', () => {
  const way = (geometry, tags) => ({ type: 'way', id: 8, bounds: { minlat: 0, minlon: 0, maxlat: 1, maxlon: 1 }, geometry, tags });
  const shape = [{ lat: 0, lon: 0 }, { lat: 1, lon: 1 }];
  assert.equal(compareResults({ elements: [way(shape, { a: '1', b: '2' })] }, { elements: [way(shape, { b: '2', a: '1' })] }).changes.get('way/8'), 'unchanged');
  assert.equal(compareResults({ elements: [way(shape, {})] }, { elements: [way([...shape, { lat: 1, lon: 0 }], {})] }).changes.get('way/8'), 'changed');
});

test('keeps non-element records and compares count summaries by total', () => {
  const count = total => ({ elements: [{ type: 'count', id: 0, tags: { total: String(total) } }] });
  assert.equal(countTotal(count(12)), 12);
  assert.equal(countTotal({ elements: [node(1, {})] }), null);
  const comparison = compareResults(count(12), count(15));
  assert.equal(comparison.countOnly, true);
  assert.deepEqual(comparison.elements, count(15).elements);
  assert.equal(comparison.changes.size, 0);
  assert.match(describeComparison(comparison, '2019-06-01'), /^12 on .+, 15 now \(\+3\)\.$/);
  assert.match(describeComparison(compareResults(count(4), count(4)), '2019-06-01'), /\(no change\)/);
});

test('a comparison that hits the output limit compares only what both searches returned in full', () => {
  const ids = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => node(from + index, { name: `N${from + index}` }));
  // Today has more matches than the limit of 5, so Overpass stopped at node 5. Node 6 existed in the past too.
  const past = { elements: [...ids(2, 4), node(6, { name: 'N6' })] };
  const now = { elements: ids(1, 5) };
  const { changes, counts, truncated, elements } = compareResults(past, now, { limit: 5 });
  assert.equal(truncated, true);
  assert.deepEqual(counts, { added: 2, removed: 0, changed: 0, unchanged: 3 }, 'node 6 is not counted as gone');
  assert.equal(changes.has('node/6'), false);
  assert.deepEqual(elements.map(item => item.id), [1, 2, 3, 4, 5]);
  assert.match(describeComparison({ countOnly: false, counts, truncated }, '2020-01-01'), /output limit was reached/);
});

test('ways and relations sort after nodes when finding the limit cutoff', () => {
  const way = id => ({ type: 'way', id, tags: {} });
  const past = { elements: [node(900, {}), way(1), way(2)] };
  const now = { elements: [node(900, {}), way(1)] };
  const result = compareResults(past, now, { limit: 2 });
  assert.equal(result.truncated, true);
  assert.deepEqual([...result.changes], [['node/900', 'unchanged'], ['way/1', 'unchanged']], 'way 2 lies past today’s cutoff');
});

test('a comparison under the limit is complete', () => {
  const result = compareResults({ elements: [node(1, {}), node(2, {})] }, { elements: [node(1, {})] }, { limit: 5 });
  assert.equal(result.truncated, false);
  assert.equal(result.counts.removed, 1);
  assert.doesNotMatch(describeComparison(result, '2020-01-01'), /limit/);
});
