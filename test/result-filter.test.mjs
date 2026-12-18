import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createResultFilter, matchesResultFilter, parseResultFilter } from '../public/result-filter.js';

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

test('the remembering filter gives the same answers as matchesResultFilter', () => {
  const cafe = { type: 'node', id: 5, tags: { name: 'Café Noir', amenity: 'cafe', 'addr:street': 'Rue de l’Église', 'addr:city': 'Łódź' } };
  const items = [bean, library, unnamed, cafe];
  const matches = createResultFilter(options);
  const typed = ['', 'bean', 'street', 'street cafe', 'way/7', 'unnamed', 'cuisine=coffee', 'wheelchair=*', 'wheelchair=no',
    'Name=BRANCH', 'addr:street="steiner street"', '"page street"', 'café', 'eglise', 'lodz', 'amenity=café', 'street pharmacy'];
  for (const text of typed) {
    const terms = parseResultFilter(text);
    assert.deepEqual(
      items.filter(item => matches(item, terms)).map(item => item.id),
      items.filter(item => matchesResultFilter(item, terms, options)).map(item => item.id),
      `same results for ${JSON.stringify(text)}`);
  }
});

test('typing folds each result once, not once per keystroke', () => {
  let folds = 0;
  const counted = { name: item => { folds++; return options.name(item); }, tag: options.tag };
  const items = Array.from({ length: 200 }, (_, index) => ({
    type: 'node', id: index, tags: { name: `Stop ${index}`, amenity: index % 2 ? 'cafe' : 'library', 'addr:city': 'Saint-Étienne' }
  }));
  const matches = createResultFilter(counted);
  const typed = 'saint etienne cafe';
  const shown = [];
  for (let length = 1; length <= typed.length; length++) {
    const terms = parseResultFilter(typed.slice(0, length));
    shown.push(items.filter(item => matches(item, terms)).length);
  }
  assert.equal(folds, items.length, `${typed.length} keystrokes over ${items.length} results fold each result once`);
  assert.equal(shown.at(-1), 100);

  folds = 0;
  for (let length = 1; length <= typed.length; length++) {
    const terms = parseResultFilter(typed.slice(0, length));
    items.forEach(item => matchesResultFilter(item, terms, counted));
  }
  assert.equal(folds, items.length * typed.length, 'without remembering, every keystroke folds every result again');
});

test('an empty filter folds nothing, and a new query’s results are folded afresh', () => {
  let folds = 0;
  const matches = createResultFilter({ name: item => { folds++; return item.tags.name; }, tag: () => '—' });
  const before = { type: 'node', id: 1, tags: { name: 'Old Mill' } };
  assert.equal(matches(before, []), true);
  assert.equal(folds, 0);
  const terms = parseResultFilter('bakery');
  assert.equal(matches(before, terms), false);
  const after = { type: 'node', id: 1, tags: { name: 'Old Mill', shop: 'bakery' } };
  assert.equal(matches(after, terms), true, 'the same element from a newer query is matched by its own tags');
  assert.equal(folds, 2);
});
