import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addHistoryEntry, canPin, clearUnpinned, filterHistory, groupHistory, historyEntryKey, historyGroup, historyLimit, loadHistory, normalizeHistoryEntry,
  orderHistory, pinLimit, relativeTime, removeHistoryEntry, serializeHistory, setHistoryPin
} from '../public/query-history.js';

const ql = (source, time, extra = {}) => ({ source, time, ...extra });
const cafe = { type: 'nwr', filters: [{ key: 'amenity', op: 'equals', value: 'cafe', end: null }] };
const clue = (time, world = false, extra = {}) => ({
  time, generated: { clue: true, ...(world ? { world: true } : {}), plan: { scope: 'viewport', place: { name: 'Zürich' }, targets: [cafe] } }, ...extra
});
const sources = entries => entries.map(entry => entry.source ?? historyEntryKey(entry).slice(0, 10));

test('reads version 1 history and asks for it to be migrated', () => {
  const legacy = JSON.stringify([
    ql('node[amenity=cafe]({{bbox}});out;', 300, { description: 'Cafés', generated: { scope: 'viewport' } }),
    clue(200),
    { time: 'yesterday', source: 'bad time' },
    { time: 150 },
    { time: 100, generated: { clue: true, plan: {} } },
    ql('way[highway]({{bbox}});out;', 50)
  ]);
  const { entries, migrated } = loadHistory(null, legacy);
  assert.equal(migrated, true);
  assert.equal(entries.length, 3);
  assert.deepEqual(entries[0], { time: 300, source: 'node[amenity=cafe]({{bbox}});out;', description: 'Cafés', generated: { scope: 'viewport' } });
  assert.equal(entries[1].generated.clue, true);
  assert.equal(entries[2].source, 'way[highway]({{bbox}});out;');
});

test('version 2 wins over version 1 and round-trips', () => {
  const stored = serializeHistory([ql('a', 2, { pinned: true }), ql('b', 1)]);
  assert.deepEqual(JSON.parse(stored).version, 2);
  const { entries, migrated } = loadHistory(stored, JSON.stringify([ql('old', 9)]));
  assert.equal(migrated, false);
  assert.deepEqual(entries, [ql('a', 2, { pinned: true }), ql('b', 1)]);
  // An empty version 2 list is still version 2: cleared history does not come back from version 1.
  assert.deepEqual(loadHistory(serializeHistory([]), JSON.stringify([ql('old', 9)])), { entries: [], migrated: false });
});

test('unreadable or missing storage falls back without throwing', () => {
  assert.deepEqual(loadHistory(null, null), { entries: [], migrated: false });
  assert.deepEqual(loadHistory('{not json', null), { entries: [], migrated: false });
  assert.deepEqual(loadHistory('{not json', JSON.stringify([ql('x', 1)])), { entries: [ql('x', 1)], migrated: true });
  assert.deepEqual(loadHistory(null, '"text"'), { entries: [], migrated: false });
  assert.deepEqual(loadHistory(JSON.stringify([ql('bare array', 1)]), null).entries, [ql('bare array', 1)]);
});

test('normalizing keeps only known fields and a true pin', () => {
  assert.deepEqual(normalizeHistoryEntry({ ...ql('q', 1), pinned: 'yes', extra: 1, description: '' }), ql('q', 1));
  assert.equal(normalizeHistoryEntry(null), null);
  assert.equal(normalizeHistoryEntry({ time: 1, source: 3 }), null);
});

test('running the same query again moves it to the top instead of adding a copy', () => {
  let entries = [];
  entries = addHistoryEntry(entries, ql('a', 1));
  entries = addHistoryEntry(entries, ql('b', 2));
  entries = addHistoryEntry(entries, ql('a\n', 3, { description: 'Again' }));
  assert.deepEqual(sources(entries), ['a\n', 'b']);
  assert.equal(entries[0].description, 'Again');
  entries = addHistoryEntry(entries, clue(4));
  entries = addHistoryEntry(entries, clue(5));
  entries = addHistoryEntry(entries, clue(6, true));
  assert.equal(entries.length, 4);
  assert.equal(entries[0].generated.world, true);
  assert.equal(entries[1].time, 5);
});

test('a re-run keeps its pin', () => {
  let entries = [ql('a', 1, { pinned: true }), ql('b', 2)];
  entries = addHistoryEntry(entries, ql('a', 3));
  assert.deepEqual(entries[0], ql('a', 3, { pinned: true }));
});

test('pinned entries stay on top and are never pushed out by the limit', () => {
  let entries = [ql('keep', 0, { pinned: true })];
  for (let time = 1; time <= historyLimit + 5; time += 1) entries = addHistoryEntry(entries, ql(`q${time}`, time));
  assert.equal(entries.length, historyLimit + 1);
  assert.equal(entries[0].source, 'keep');
  assert.equal(entries[1].source, `q${historyLimit + 5}`);
  assert.equal(entries.at(-1).source, 'q6');
});

test('ordering puts pinned first, newest first, and merges duplicates', () => {
  const ordered = orderHistory([ql('old pin', 1, { pinned: true }), ql('new', 9), ql('new pin', 5, { pinned: true }), ql('new', 3, { pinned: true })]);
  assert.deepEqual(ordered, [ql('new', 9, { pinned: true }), ql('new pin', 5, { pinned: true }), ql('old pin', 1, { pinned: true })]);
  assert.deepEqual(sources(orderHistory([ql('a', 1), ql('b', 2), ql('c', 3)], 2)), ['c', 'b']);
});

test('pinning, unpinning and the pin limit', () => {
  const key = historyEntryKey(ql('b', 1));
  let entries = setHistoryPin([ql('a', 2), ql('b', 1)], key, true);
  assert.deepEqual(entries, [ql('b', 1, { pinned: true }), ql('a', 2)]);
  entries = setHistoryPin(entries, key, false);
  assert.deepEqual(entries, [ql('a', 2), ql('b', 1)]);
  const full = Array.from({ length: pinLimit }, (_, index) => ql(`p${index}`, index + 10, { pinned: true }));
  assert.equal(canPin(full), false);
  const withOne = [...full, ql('extra', 1)];
  assert.equal(setHistoryPin(withOne, historyEntryKey(ql('extra', 1)), true), withOne);
});

test('unpinning re-applies the cap to unpinned entries', () => {
  const unpinned = Array.from({ length: historyLimit }, (_, index) => ql(`u${index}`, index + 100));
  const entries = setHistoryPin([ql('old', 1, { pinned: true }), ...unpinned], historyEntryKey(ql('old', 1)), false);
  assert.equal(entries.length, historyLimit);
  assert.ok(!entries.some(entry => entry.source === 'old'));
});

test('removing one entry and clearing unpinned', () => {
  const entries = [ql('a', 3, { pinned: true }), ql('b', 2), clue(1)];
  assert.deepEqual(sources(removeHistoryEntry(entries, historyEntryKey(ql('b', 0)))), ['a', 'clue:map:{']);
  assert.deepEqual(removeHistoryEntry(entries, 'ql:missing'), entries);
  assert.deepEqual(clearUnpinned(entries), [ql('a', 3, { pinned: true })]);
});

test('the filter matches description, query text, label and clue plan, ignoring case and accents', () => {
  const entries = [
    ql('node[amenity=library]({{bbox}});out;', 3, { description: 'Libraries in Paris' }),
    ql('way[highway=motorway];out;', 2),
    clue(1)
  ];
  const label = entry => entry.generated?.clue ? 'Clues · Café' : '';
  const match = text => filterHistory(entries, text, label).map(entry => entry.time);
  assert.deepEqual(match(''), [3, 2, 1]);
  assert.deepEqual(match('   '), [3, 2, 1]);
  assert.deepEqual(match('paris'), [3]);
  assert.deepEqual(match('amenity=library'), [3]);
  assert.deepEqual(match('MOTORWAY'), [2]);
  assert.deepEqual(match('cafe'), [1]);
  assert.deepEqual(match('zurich'), [1]);
  assert.deepEqual(match('libraries out'), [3]);
  assert.deepEqual(match('libraries motorway'), []);
});

test('history groups entries under day headings', () => {
  const now = new Date(2026, 11, 21, 15, 0).getTime();
  const at = (day, hour) => new Date(2026, 11, day, hour, 0).getTime();
  const entries = orderHistory([
    ql('pinned old', at(1, 9), { pinned: true }),
    ql('this afternoon', at(21, 14)),
    ql('after midnight', at(21, 0)),
    ql('late yesterday', at(20, 23)),
    ql('last tuesday', at(16, 10)),
    ql('a week ago', at(14, 10)),
    ql('november', new Date(2026, 10, 2, 8).getTime())
  ]);
  const groups = groupHistory(entries, now);
  assert.deepEqual(groups.map(group => group.label), ['Pinned', 'Today', 'Yesterday', 'Past 7 days', 'Older']);
  assert.deepEqual(groups.map(group => group.entries.map(entry => entry.source)), [
    ['pinned old'], ['this afternoon', 'after midnight'], ['late yesterday'], ['last tuesday'], ['a week ago', 'november']
  ]);
  // Empty groups are left out, and a clock a little ahead of an entry still reads as today.
  assert.deepEqual(groupHistory([ql('soon', now + 60000)], now).map(group => group.key), ['today']);
  assert.deepEqual(groupHistory([], now), []);
  assert.equal(historyGroup(ql('x', at(15, 12)), now), 'week');
  assert.equal(historyGroup(ql('x', at(14, 23)), now), 'older');
});

test('relative time labels', () => {
  const now = new Date(2026, 11, 16, 14, 30).getTime();
  const at = (...parts) => new Date(...parts).getTime();
  assert.equal(relativeTime(now - 10000, now), 'Just now');
  assert.equal(relativeTime(now + 60000, now), 'Just now');
  assert.equal(relativeTime(now - 5 * 60000, now), '5 min ago');
  assert.equal(relativeTime(now - 59 * 60000, now), '59 min ago');
  assert.equal(relativeTime(at(2026, 11, 16, 11, 0), now), '3 hr ago');
  assert.equal(relativeTime(at(2026, 11, 15, 23, 0), now), 'Yesterday');
  assert.equal(relativeTime(at(2026, 11, 15, 0, 5), now), 'Yesterday');
  assert.equal(relativeTime(at(2026, 11, 12, 9, 0), now), '4 days ago');
  assert.equal(relativeTime(at(2026, 10, 2, 9, 0), now, 'en-US'), 'Nov 2');
  assert.equal(relativeTime(at(2025, 10, 2, 9, 0), now, 'en-US'), 'Nov 2, 2025');
  // Just after midnight, an entry from late last night is yesterday, while one 20 minutes ago is still in minutes.
  const earlyMorning = at(2026, 11, 16, 0, 30);
  assert.equal(relativeTime(at(2026, 11, 15, 23, 0), earlyMorning), 'Yesterday');
  assert.equal(relativeTime(at(2026, 11, 16, 0, 10), earlyMorning), '20 min ago');
});

test('history search folds letters the way the results filter does', () => {
  const entries = [
    ql('nwr["name"="Hauptstraße"]({{bbox}});out;', 3, { description: 'Hauptstraße in Köln' }),
    ql('nwr["amenity"="cafe"]({{bbox}});out;', 2, { description: 'Cafés in Łódź' }),
    clue(1)
  ];
  entries[2].generated.plan.place = 'Tromsø, Norway';
  const match = text => filterHistory(entries, text).map(entry => entry.time);
  assert.deepEqual(match('strasse'), [3]);
  assert.deepEqual(match('STRASSE koln'), [3]);
  assert.deepEqual(match('lodz'), [2]);
  assert.deepEqual(match('Łódź'), [2]);
  assert.deepEqual(match('tromso'), [1]);
  assert.deepEqual(match('hauptstraße'), [3]);
});
