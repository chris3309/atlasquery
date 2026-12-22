import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { presentElements } from '../public/time-machine.js';

const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

test('results let map clicks through while a point-placing tool is on', () => {
  for (const tool of ['measure-active', 'sun-active', 'sight-active', 'range-active']) {
    const rule = new RegExp(`#map\\.${tool} \\.leaflet-overlay-pane path\\.leaflet-interactive[^{]*\\{[^}]*pointer-events:none`);
    assert.match(css, rule, `${tool} should turn off pointer events on result shapes`);
  }
});

test('the density map counts only elements that exist today', () => {
  const elements = [
    { type: 'node', id: 1, lat: 1, lon: 1 },
    { type: 'way', id: 2, center: { lat: 2, lon: 2 } },
    { type: 'node', id: 3, lat: 3, lon: 3 },
    { type: 'count', id: 0, tags: { total: '3' } },
    { type: 'node', id: null }
  ];
  const changes = new Map([['node/1', 'added'], ['way/2', 'removed'], ['node/3', 'unchanged']]);
  assert.deepEqual(presentElements(elements, changes).map(item => `${item.type}/${item.id}`), ['node/1', 'node/3']);
  assert.deepEqual(presentElements(elements, new Map()).map(item => item.id), [1, 2, 3]);
  assert.deepEqual(presentElements(elements).map(item => item.id), [1, 2, 3]);
});
