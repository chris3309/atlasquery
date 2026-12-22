import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ariaSort, createNaturalCompare, focusAfterRender, isBlank, nextSort, pageForKey, shownSummary, sortRows } from '../public/table-sort.js';

const ids = rows => rows.map(row => row.id);

test('a header press cycles ascending, descending, then the default order', () => {
  let state = nextSort(null, 'name');
  assert.deepEqual(state, { key: 'name', direction: 'ascending' });
  state = nextSort(state, 'name');
  assert.deepEqual(state, { key: 'name', direction: 'descending' });
  assert.equal(nextSort(state, 'name'), null);
  assert.deepEqual(nextSort(state, 'tag'), { key: 'tag', direction: 'ascending' });
  assert.deepEqual(nextSort({ key: 'name', direction: 'ascending' }, 'score'), { key: 'score', direction: 'ascending' });
});

test('aria-sort names the sorted column only', () => {
  const state = { key: 'name', direction: 'descending' };
  assert.equal(ariaSort(state, 'name'), 'descending');
  assert.equal(ariaSort(state, 'tag'), 'none');
  assert.equal(ariaSort(null, 'name'), 'none');
  assert.equal(ariaSort({ key: 'name', direction: 'sideways' }, 'name'), 'none');
});

test('blank values are null, NaN, empty text or empty arrays', () => {
  for (const value of [null, undefined, NaN, '', '  ', [], [null, '']]) assert.equal(isBlank(value), true, String(value));
  for (const value of [0, 'a', '0', [0, null], false]) assert.equal(isBlank(value), false, String(value));
});

test('text compares naturally, ignoring case and accents', () => {
  const compare = createNaturalCompare('en');
  const sorted = ['Gate 10', 'gate 9', 'Gate 1', 'café B', 'Cafe a', 'Zoo', 'apple'].sort(compare);
  assert.deepEqual(sorted, ['apple', 'Cafe a', 'café B', 'Gate 1', 'gate 9', 'Gate 10', 'Zoo']);
  assert.equal(compare('Main', 'MAIN'), 0);
  assert.ok(compare('node', 'way') < 0);
  assert.ok(compare('amenity=cafe', 'amenity=bar') > 0);
});

test('numbers compare by size, come before text, and arrays compare item by item', () => {
  const compare = createNaturalCompare('en');
  assert.deepEqual([10, 9, 100, -1, 0.5].sort(compare), [-1, 0.5, 9, 10, 100]);
  assert.ok(compare(5, 'five') < 0);
  assert.ok(compare('five', 5) > 0);
  assert.deepEqual([[38.6, -90.2], [38.6, -90.3], [12, 50]].sort(compare), [[12, 50], [38.6, -90.3], [38.6, -90.2]]);
  assert.ok(compare([1, null], [1, 2]) > 0);
});

const rows = [
  { id: 1, name: 'Gate 10', score: 40 },
  { id: 2, name: null, score: 90 },
  { id: 3, name: 'gate 9', score: null },
  { id: 4, name: 'Bean There', score: 90 },
  { id: 5, name: '', score: 12 },
  { id: 6, name: 'bean there', score: NaN }
];
const columns = { name: row => row.name, score: row => row.score };

test('sorting keeps the default order without a state or for an unknown column', () => {
  assert.deepEqual(ids(sortRows(rows, null, columns)), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(ids(sortRows(rows, { key: 'sight', direction: 'ascending' }, columns)), [1, 2, 3, 4, 5, 6]);
  const copy = sortRows(rows, null, columns);
  assert.notEqual(copy, rows);
});

test('sorting ascending and descending puts blanks last and keeps ties in default order', () => {
  assert.deepEqual(ids(sortRows(rows, { key: 'name', direction: 'ascending' }, columns, { locale: 'en' })), [4, 6, 3, 1, 2, 5]);
  assert.deepEqual(ids(sortRows(rows, { key: 'name', direction: 'descending' }, columns, { locale: 'en' })), [1, 3, 4, 6, 2, 5]);
  assert.deepEqual(ids(sortRows(rows, { key: 'score', direction: 'ascending' }, columns)), [5, 1, 2, 4, 3, 6]);
  assert.deepEqual(ids(sortRows(rows, { key: 'score', direction: 'descending' }, columns)), [2, 4, 1, 5, 3, 6]);
});

test('sorting does not change the input', () => {
  const before = ids(rows);
  sortRows(rows, { key: 'name', direction: 'descending' }, columns);
  assert.deepEqual(ids(rows), before);
});

test('the shown summary appears only when the filter hides results', () => {
  assert.equal(shownSummary(42, 310, 'en-US'), '42 of 310 shown');
  assert.equal(shownSummary(0, 310, 'en-US'), '0 of 310 shown');
  assert.equal(shownSummary(1200, 3400, 'en-US'), '1,200 of 3,400 shown');
  assert.equal(shownSummary(310, 310, 'en-US'), '');
  assert.equal(shownSummary(0, 0, 'en-US'), '');
});

test('filtering before sorting gives the same order as sorting then filtering', () => {
  const items = Array.from({ length: 60 }, (_, index) => ({
    id: index, name: index % 7 === 0 ? null : `Gate ${index % 9}`, kept: index % 3 !== 1
  }));
  const columns = { name: item => item.name };
  for (const state of [null, { key: 'name', direction: 'ascending' }, { key: 'name', direction: 'descending' }]) {
    const sortedFirst = sortRows(items, state, columns).filter(item => item.kept).map(item => item.id);
    const filteredFirst = sortRows(items.filter(item => item.kept), state, columns).map(item => item.id);
    assert.deepEqual(filteredFirst, sortedFirst, `same order for ${state?.direction ?? 'the default order'}`);
  }
});

test('the page that holds a selected row', () => {
  const rows = Array.from({ length: 12 }, (_, index) => ({ key: `node/${index}` }));
  const keyOf = row => row.key;
  assert.equal(pageForKey(rows, 'node/0', keyOf, 5, 2), 0);
  assert.equal(pageForKey(rows, 'node/4', keyOf, 5, 0), 0);
  assert.equal(pageForKey(rows, 'node/5', keyOf, 5, 0), 1);
  assert.equal(pageForKey(rows, 'node/11', keyOf, 5, 0), 2);
  assert.equal(pageForKey(rows, 'node/7', keyOf, 5, 1), 1);
  // Filtered out or nothing selected: the table stays where it is.
  assert.equal(pageForKey(rows, 'way/1', keyOf, 5, 1), null);
  assert.equal(pageForKey(rows, null, keyOf, 5, 1), null);
  assert.equal(pageForKey([], 'node/1', keyOf, 5, 0), null);
});

test('focus after the table is redrawn', () => {
  const state = (keys, previousDisabled = false, nextDisabled = false) => ({ keys, previousDisabled, nextDisabled });
  assert.equal(focusAfterRender(null, state(['a'])), null);
  assert.deepEqual(focusAfterRender({ kind: 'row', key: 'b' }, state(['a', 'b'])), { kind: 'row', key: 'b' });
  // The focused row left the page, as after a filter: the first row takes focus, or the filter box when none is left.
  assert.deepEqual(focusAfterRender({ kind: 'row', key: 'z' }, state(['a', 'b'])), { kind: 'row', key: 'a' });
  assert.deepEqual(focusAfterRender({ kind: 'row', key: 'z' }, state([])), { kind: 'filter' });
  // Next on the last page is disabled, so focus moves to Previous; with both disabled it lands on the page count.
  assert.deepEqual(focusAfterRender({ kind: 'next' }, state(['a'], false, false)), { kind: 'next' });
  assert.deepEqual(focusAfterRender({ kind: 'next' }, state(['a'], false, true)), { kind: 'previous' });
  assert.deepEqual(focusAfterRender({ kind: 'previous' }, state(['a'], true, false)), { kind: 'next' });
  assert.deepEqual(focusAfterRender({ kind: 'previous' }, state(['a'], true, true)), { kind: 'info' });
});
