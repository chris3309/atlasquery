import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeClueFeature, parseClueFeature } from '../public/clue-editor.js';

const filter = (key, op, value = null, end = null) => ({ key, op, value, end });

test('clue features written by the editor read back unchanged', () => {
  const features = [
    [{ type: 'way', filters: [filter('amenity', 'equals', 'place_of_worship'), filter('religion', 'equals', 'muslim')] }],
    [{ type: 'nwr', filters: [filter('disused:building', 'exists')] },
      { type: 'nwr', filters: [filter('building', 'exists'), filter('abandoned', 'equals', 'yes')] }],
    [{ type: 'node', filters: [filter('name', 'prefix', 'Saint'), filter('shop', 'not_equals', 'no'), filter('fee', 'missing')] }],
    [{ type: 'nwr', filters: [filter('addr:housenumber', 'number_range', '100', '200'), filter('addr:street', 'equals', 'Main Street')] }],
    [{ type: 'nwr', filters: [filter('name', 'equals', 'Fish or Chips')] }]
  ];
  for (const feature of features) assert.deepEqual(parseClueFeature(describeClueFeature(feature)), feature, describeClueFeature(feature));
});

test('an edited multi-tag clue keeps each tag separate', () => {
  assert.deepEqual(parseClueFeature('way amenity=place_of_worship + religion=jewish'), [
    { type: 'way', filters: [filter('amenity', 'equals', 'place_of_worship'), filter('religion', 'equals', 'jewish')] }
  ]);
});

test('presets and plain tags still work, and stray words are refused', () => {
  assert.deepEqual(parseClueFeature('café'), [{ type: 'nwr', filters: [filter('amenity', 'equals', 'cafe')] }]);
  assert.deepEqual(parseClueFeature('waterway = river'), [{ type: 'nwr', filters: [filter('waterway', 'equals', 'river')] }]);
  assert.throws(() => parseClueFeature('fountain'), /OpenStreetMap tag/);
  assert.throws(() => parseClueFeature(''), /OpenStreetMap tag/);
  assert.throws(() => parseClueFeature('way =cafe'), /OpenStreetMap tag/);
  assert.throws(() => parseClueFeature('amenity=cafe + wheelchair'), /OpenStreetMap tag/, 'a bare key needs an element type');
});
