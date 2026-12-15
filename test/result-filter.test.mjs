import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesResultFilter, parseResultFilter } from '../public/result-filter.js';

const options = {
  name: item => item.tags?.name || `Unnamed ${item.type}`,
  tag: item => item.tags?.amenity ? `amenity=${item.tags.amenity}` : '—'
};
const bean = { type: 'node', id: 42, tags: { name: 'Bean There', amenity: 'cafe', cuisine: 'coffee_shop', 'addr:street': 'Steiner Street', wheelchair: 'yes' } };
const library = { type: 'way', id: 7, tags: { name: 'Park Branch Library', amenity: 'library', 'addr:street': 'Page Street' } };
const unnamed = { type: 'relation', id: 9 };
const filter = text => [bean, library, unnamed].filter(item => matchesResultFilter(item, parseResultFilter(text), options)).map(item => item.id);

test('parses words, quoted phrases and tag terms', () => {
  assert.deepEqual(parseResultFilter('  Bean  "Steiner Street" Cuisine=Coffee wheelchair=* '), [
    { text: 'bean' }, { text: 'steiner street' }, { key: 'cuisine', value: 'coffee' }, { key: 'wheelchair', value: '' }
  ]);
  assert.deepEqual(parseResultFilter(''), []);
  assert.deepEqual(parseResultFilter('=cafe'), [{ text: '=cafe' }]);
  assert.deepEqual(parseResultFilter('"open'), [{ text: 'open' }]);
  assert.deepEqual(parseResultFilter('name="Bean There" cafe'), [{ key: 'name', value: 'bean there' }, { text: 'cafe' }]);
});

test('an empty filter keeps every result', () => {
  assert.deepEqual(filter(''), [42, 7, 9]);
});

test('plain words still match the name, main tag and element', () => {
  assert.deepEqual(filter('bean'), [42]);
  assert.deepEqual(filter('amenity=library'), [7]);
  assert.deepEqual(filter('way/7'), [7]);
  assert.deepEqual(filter('relation'), [9]);
  assert.deepEqual(filter('unnamed'), [9]);
});

test('plain words also match any tag key or value', () => {
  assert.deepEqual(filter('coffee'), [42]);
  assert.deepEqual(filter('street'), [42, 7]);
  assert.deepEqual(filter('"page street"'), [7]);
  assert.deepEqual(filter('wheelchair'), [42]);
});

test('every term must match', () => {
  assert.deepEqual(filter('street cafe'), [42]);
  assert.deepEqual(filter('street pharmacy'), []);
});

test('key=text matches part of that tag value, and key=* any value', () => {
  assert.deepEqual(filter('cuisine=coffee'), [42]);
  assert.deepEqual(filter('addr:street=page'), [7]);
  assert.deepEqual(filter('wheelchair=*'), [42]);
  assert.deepEqual(filter('wheelchair=no'), []);
  assert.deepEqual(filter('Name=BRANCH'), [7]);
  assert.deepEqual(filter('addr:street="steiner street"'), [42]);
});

test('the filter ignores accents on both sides', () => {
  const cafe = { type: 'node', id: 5, tags: { name: 'Café Noir', amenity: 'cafe', 'addr:street': 'Rue de l’Église' } };
  const find = text => [bean, cafe].filter(item => matchesResultFilter(item, parseResultFilter(text), options)).map(item => item.id);
  assert.deepEqual(find('café'), [42, 5], 'café finds the plain cafe tag');
  assert.deepEqual(find('CAFÉ'), [42, 5]);
  assert.deepEqual(find('café'), [42, 5], 'a decomposed é matches too');
  assert.deepEqual(find('noir cafe'), [5]);
  assert.deepEqual(find('amenity=café'), [42, 5]);
  assert.deepEqual(find('addr:street=eglise'), [5]);
  assert.deepEqual(find('"café noir"'), [5]);
});
