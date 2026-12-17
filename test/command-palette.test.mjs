import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterActions, firstEnabled, fuzzyScore, highlightSegments, isPaletteShortcut, moveActive, paletteActions, shortcutLabels } from '../public/command-palette.js';

const titles = (query, count = 1) => filterActions(paletteActions, query).slice(0, count).map(result => result.action.title);

test('fuzzy score matches in-order subsequences and rejects the rest', () => {
  assert.deepEqual(fuzzyScore('run', 'Run query').positions, [0, 1, 2]);
  assert.deepEqual(fuzzyScore('rq', 'Run query').positions, [0, 4]);
  assert.equal(fuzzyScore('qr', 'Run'), null);
  assert.equal(fuzzyScore('longer than text', 'short'), null);
  assert.deepEqual(fuzzyScore('', 'anything'), { score: 0, positions: [] });
});

test('fuzzy score prefers consecutive characters and word starts', () => {
  assert.ok(fuzzyScore('sat', 'Basemap: Satellite').score > fuzzyScore('sat', 'Switch to Where was this taken?').score);
  assert.deepEqual(fuzzyScore('sat', 'Basemap: Satellite').positions, [9, 10, 11]);
  assert.ok(fuzzyScore('ex', 'Export').score > fuzzyScore('ex', 'Load example').score);
  assert.ok(fuzzyScore('gj', 'Export GeoJSON').score > fuzzyScore('gj', 'Generate a big json').score);
});

test('fuzzy score ignores case and accents and points into the original text', () => {
  const match = fuzzyScore('CAFE', 'Load example: Cafés');
  assert.deepEqual(match.positions, [14, 15, 16, 17]);
  assert.deepEqual(fuzzyScore('cafés', 'Cafes').positions, [0, 1, 2, 3, 4]);
});

test('filter ranks the most direct action first', () => {
  assert.deepEqual(titles('run'), ['Run query']);
  assert.deepEqual(titles('gen'), ['Generate query']);
  assert.deepEqual(titles('csv'), ['Export CSV']);
  assert.deepEqual(titles('turbo'), ['Open in Overpass Turbo']);
  assert.deepEqual(titles('hist'), ['Open history']);
  assert.deepEqual(titles('cpy lnk'), ['Copy query link']);
  assert.deepEqual(titles('where'), ['Switch to Where was this taken?']);
  assert.deepEqual(titles('export', 4).sort(), ['Export CSV', 'Export GPX', 'Export GeoJSON', 'Export KML']);
  assert.deepEqual(titles('kml'), ['Export KML']);
  assert.deepEqual(titles('gpx'), ['Export GPX']);
});

test('every word must match and keywords find actions their titles do not name', () => {
  assert.deepEqual(titles('base sat', 2), ['Basemap: Satellite (Wayback)', 'Basemap: Daily satellite']);
  assert.deepEqual(titles('bike'), ['Load example: Cycleways']);
  assert.deepEqual(titles('viewshed'), ['Toggle line of sight']);
  assert.deepEqual(titles('photo'), ['Switch to Where was this taken?']);
  const keyword = filterActions(paletteActions, 'viewshed')[0];
  assert.deepEqual(keyword.positions, [], 'keyword matches are not highlighted in the title');
  assert.deepEqual(filterActions(paletteActions, 'xyzzy'), []);
  assert.deepEqual(filterActions(paletteActions, 'run xyzzy'), []);
});

test('an empty query lists every action in order', () => {
  const all = filterActions(paletteActions, '   ');
  assert.equal(all.length, paletteActions.length);
  assert.deepEqual(all.map(result => result.action.id), paletteActions.map(action => action.id));
});

test('covers each workspace action with a distinct id and a target selector', () => {
  const ids = paletteActions.map(action => action.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ['run', 'generate', 'example-cafes', 'example-parks', 'example-cycleways', 'mode-query', 'mode-clues', 'basemap-dark', 'basemap-light', 'basemap-wayback', 'basemap-daily', 'compare', 'timeline', 'clusters', 'cinema', 'radar', 'map-tools', 'sight', 'fit', 'locate', 'copy-link', 'copy-query', 'turbo', 'export-geojson', 'export-csv', 'export-kml', 'export-gpx', 'history', 'help']) {
    assert.ok(ids.includes(id), id);
  }
  for (const action of paletteActions) assert.match(action.target, /^(#[\w-]+|\[data-[\w-]+="[\w-]+"\])$/);
});

test('highlight segments group matched and unmatched runs', () => {
  assert.deepEqual(highlightSegments('Run query', [0, 1, 4]), [
    { text: 'Ru', match: true },
    { text: 'n ', match: false },
    { text: 'q', match: true },
    { text: 'uery', match: false }
  ]);
  assert.deepEqual(highlightSegments('abc'), [{ text: 'abc', match: false }]);
  assert.deepEqual(highlightSegments('', [0]), []);
});

test('moving the active row wraps and skips disabled rows', () => {
  const rows = [{ disabled: true }, {}, { disabled: true }, {}];
  assert.equal(firstEnabled(rows), 1);
  assert.equal(moveActive(rows, 1, 1), 3);
  assert.equal(moveActive(rows, 3, 1), 1);
  assert.equal(moveActive(rows, 1, -1), 3);
  assert.equal(moveActive(rows, -1, 1), 1);
  assert.equal(moveActive([{ disabled: true }], 0, 1), -1);
  assert.equal(moveActive([], 0, 1), -1);
  assert.equal(firstEnabled([{ disabled: true }]), -1);
});

test('recognizes Ctrl+K and Cmd+K only', () => {
  assert.ok(isPaletteShortcut({ key: 'k', ctrlKey: true }));
  assert.ok(isPaletteShortcut({ key: 'K', metaKey: true }));
  assert.ok(!isPaletteShortcut({ key: 'k' }));
  assert.ok(!isPaletteShortcut({ key: 'k', ctrlKey: true, shiftKey: true }));
  assert.ok(!isPaletteShortcut({ key: 'k', ctrlKey: true, altKey: true }));
  assert.ok(!isPaletteShortcut({ key: 'Enter', ctrlKey: true }));
});

test('labels shortcuts for the platform', () => {
  assert.deepEqual(shortcutLabels(true), { palette: '⌘K', run: '⌘ ↵' });
  assert.deepEqual(shortcutLabels(false), { palette: 'Ctrl K', run: 'Ctrl ↵' });
});
