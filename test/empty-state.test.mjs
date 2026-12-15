import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyState } from '../public/empty-state.js';

test('a filter that hides every row offers to clear it', () => {
  const state = emptyState({ filter: '  cuisine=coffee ' });
  assert.equal(state.title, 'No results match “cuisine=coffee”.');
  assert.equal(state.action, 'clear-filter');
});

test('a long filter is shortened in the message', () => {
  const state = emptyState({ filter: 'x'.repeat(80) });
  assert.equal(state.title, `No results match “${'x'.repeat(39)}…”.`);
});

test('the filter message wins while a query is running', () => {
  assert.equal(emptyState({ filter: 'park', running: true }).action, 'clear-filter');
});

test('a running query with no rows says it is searching', () => {
  const state = emptyState({ running: true });
  assert.equal(state.title, 'Searching OpenStreetMap…');
  assert.equal(state.action, undefined);
});

test('before any results load it asks for a query', () => {
  assert.equal(emptyState({ loaded: false }).title, 'No results yet.');
});

test('zero matches in the map view offers to zoom out', () => {
  const state = emptyState();
  assert.equal(state.title, 'No matches in this map area.');
  assert.equal(state.action, 'zoom-out');
});

test('zero matches in a named area does not offer to zoom out', () => {
  const state = emptyState({ viewScoped: false });
  assert.equal(state.title, 'No matches for this search.');
  assert.equal(state.action, undefined);
});
