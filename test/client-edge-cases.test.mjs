import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyState } from '../public/empty-state.js';
import { foldText, matchesResultFilter, parseResultFilter } from '../public/result-filter.js';
import { parseShareHash } from '../public/share-link.js';
import { formatClock, parseOffset } from '../public/sun.js';

const hashWithMap = map => '#' + new URLSearchParams({ q: 'node(1);out;', map }).toString();

test('a share link with blank map fields keeps the query but drops the view', () => {
  // Number('') and Number(' ') are 0, so these used to open the map on 0° 0° in the Gulf of Guinea.
  for (const map of ['5//', '5/ / ', '5/40/', '5//-90', '5/40/ ', '5/\t/12']) {
    assert.deepEqual(parseShareHash(hashWithMap(map)), { query: 'node(1);out;', clues: null, world: false, view: null, state: null }, map);
  }
  // Ordinary decimal views still load, including negative zero and trailing zeros.
  assert.deepEqual(parseShareHash(hashWithMap('12/-0.00000/180.00000')).view, { lat: -0, lng: 180, zoom: 12 });
  assert.deepEqual(parseShareHash(hashWithMap('7/-33.86880/151.20930')).view, { lat: -33.8688, lng: 151.2093, zoom: 7 });
});

test('the filter folds letters that Unicode does not split into a base letter and an accent', () => {
  const places = [
    ['Łódź Kaliska', 'lodz'],
    ['Øresundsbron', 'oresund'],
    ['Đà Nẵng', 'da nang'],
    ['Hauptstraße', 'hauptstrasse'],
    ['Æbeltoft', 'aebeltoft'],
    ['Œuvre', 'oeuvre'],
    ['Diyarbakır', 'diyarbakir'],
    ['Þingvellir', 'thingvellir']
  ];
  for (const [name, typed] of places) {
    const item = { type: 'node', id: 1, tags: { name } };
    assert.ok(matchesResultFilter(item, parseResultFilter(typed), { name: entry => entry.tags.name, tag: () => '—' }),
      `${typed} should find ${name}`);
  }
  // Typing the letter itself still works, and plain accents still fold as before.
  assert.equal(foldText('ŁÓDŹ'), foldText('łódź'));
  assert.equal(foldText('Café'), 'cafe');
});

test('a long filter with emoji is shortened without splitting a character', () => {
  const filter = 'a'.repeat(38) + '😀😀 bakery';
  const { title } = emptyState({ filter });
  assert.equal(title, `No results match “${'a'.repeat(38)}😀…”.`);
  assert.ok(title.isWellFormed(), 'no lone surrogate in the title');
  // Twenty emoji are twenty characters, which fit without shortening.
  const short = '🌋'.repeat(20);
  assert.equal(emptyState({ filter: short }).title, `No results match “${short}”.`);
});

test('UTC offsets written with a true minus sign or a dash are read', () => {
  // Wikipedia and many time zone tables write UTC−05:00 with U+2212 MINUS SIGN.
  assert.equal(parseOffset('−05:00'), -300);
  assert.equal(parseOffset('UTC−03:30'), -210);
  assert.equal(parseOffset('–08:00'), -480);
  assert.equal(parseOffset('+05:30'), 330);
});

test('clock times without seconds round to the nearest minute, as the time slider does', () => {
  // A shadow match at 14:29:45 used to read 14:29, then set the time field to 14:30 when selected.
  assert.equal(formatClock(Date.UTC(2024, 5, 21, 14, 29, 45), 0), '14:30');
  assert.equal(formatClock(Date.UTC(2024, 5, 21, 14, 29, 29), 0), '14:29');
  assert.equal(formatClock(Date.UTC(2024, 5, 21, 23, 59, 40), 0), '00:00');
  assert.equal(formatClock(Date.UTC(2024, 5, 21, 14, 29, 45), 0, true), '14:29:45');
});
