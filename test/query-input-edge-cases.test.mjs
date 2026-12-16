import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseClueFeature } from '../public/clue-editor.js';
import { templateQuery } from '../public/query.js';

const filter = (key, op, value = null, end = null) => ({ key, op, value, end });
const equals = (type, key, value) => ({ type, filters: [filter(key, 'equals', value)] });

test('a template list with a serial comma before "and" still matches', () => {
  const expected = templateQuery('Find cafes, parks and libraries');
  assert.ok(expected);
  assert.equal(templateQuery('Find cafes, parks, and libraries'), expected);
  assert.equal(templateQuery('Find cafes, parks, and libraries.'), expected);
  assert.equal(templateQuery('Find cafes, and fountains'), null, 'an unknown feature is still refused');
});

test('a clue preset name matches without its accent', () => {
  for (const text of ['cafe', 'Cafe', 'CAFE', 'café']) {
    assert.deepEqual(parseClueFeature(text), [equals('nwr', 'amenity', 'cafe')], text);
  }
});

test('untyped tag alternatives joined by "or" read as separate alternatives', () => {
  assert.deepEqual(parseClueFeature('amenity=cafe or amenity=restaurant'),
    [equals('nwr', 'amenity', 'cafe'), equals('nwr', 'amenity', 'restaurant')]);
  assert.deepEqual(parseClueFeature('amenity=cafe or way building=yes'),
    [equals('nwr', 'amenity', 'cafe'), equals('way', 'building', 'yes')]);
  assert.deepEqual(parseClueFeature('shop=bakery or name starts with Saint'),
    [equals('nwr', 'shop', 'bakery'), { type: 'nwr', filters: [filter('name', 'prefix', 'Saint')] }]);
  assert.deepEqual(parseClueFeature('name=Fish or Chips'), [equals('nwr', 'name', 'Fish or Chips')],
    'words after "or" that are not a tag stay in the value');
});
