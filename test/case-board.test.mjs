import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addPin, caseBackupKey, caseFileName, caseStorageKey, caseToGeoJSON, createPin, findDuplicate, loadCase, makePinId,
  maxNoteLength, maxPins, mergePins, normalizePin, parseCaseFile, parseStoredCase, pinKey, removePin, restorePin,
  saveCase, serializeCase, updatePin, CaseImportError
} from '../public/case-board.js';

let counter = 0;
const ids = () => ({ random: () => (++counter % 1000) / 1000 });
const at = iso => Date.parse(iso);

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); }
  };
}

const cafe = (overrides = {}) => createPin({ name: 'Blue Cafe', lat: 38.627, lon: -90.1994, osm: { type: 'node', id: 42 }, tag: 'amenity=cafe', ...overrides }, { now: at('2026-12-01T10:00:00Z'), ...ids() });
const spot = (lat, lon, now = '2026-12-02T10:00:00Z') => createPin({ name: `Point ${lat}, ${lon}`, lat, lon }, { now: at(now), ...ids() });

test('createPin cleans its input and defaults the label', () => {
  const pin = cafe({ name: '  Blue Cafe  ', note: 'Seen in photo 3' });
  assert.equal(pin.name, 'Blue Cafe');
  assert.equal(pin.label, 'lead');
  assert.equal(pin.note, 'Seen in photo 3');
  assert.deepEqual(pin.osm, { type: 'node', id: 42 });
  assert.equal(pin.tag, 'amenity=cafe');
  assert.equal(pin.created, '2026-12-01T10:00:00.000Z');
  assert.match(pin.id, /^pin-[a-z0-9]+-[a-z0-9]{6}$/);
  assert.equal(createPin({ name: '', lat: 1, lon: 2, tag: '—' }).name, 'Pinned point');
  assert.equal(createPin({ name: 'x', lat: 1, lon: 2, tag: '—' }).tag, '');
  assert.equal(createPin({ name: 'x', lat: 1, lon: 190 }).lon, -170);
  assert.equal(createPin({ name: 'x', lat: 1, lon: 2, osm: { type: 'node', id: -5 } }).osm, null);
  assert.equal(createPin({ name: 'x', lat: 1, lon: 2, label: 'nonsense' }).label, 'lead');
  assert.throws(() => createPin({ name: 'x', lat: 95, lon: 2 }));
  assert.throws(() => createPin({ name: 'x', lat: NaN, lon: 2 }));
});

test('makePinId is stable for the same time and randomness', () => {
  assert.equal(makePinId(0, () => 0), 'pin-0-000000');
  assert.notEqual(makePinId(1000, () => .1), makePinId(1000, () => .2));
});

test('add, update and delete keep the list newest first', () => {
  let pins = [];
  const first = cafe();
  const second = spot(10, 20);
  pins = addPin(pins, first).pins;
  const added = addPin(pins, second);
  assert.equal(added.status, 'added');
  pins = added.pins;
  assert.deepEqual(pins.map(pin => pin.id), [second.id, first.id]);

  const duplicate = addPin(pins, cafe({ name: 'Same node, other name' }));
  assert.equal(duplicate.status, 'duplicate');
  assert.equal(duplicate.pin.id, first.id);
  assert.equal(duplicate.pins, pins);

  const updated = updatePin(pins, first.id, { note: 'Owner confirmed', label: 'confirmed', name: 'ignored', lat: 0 });
  assert.equal(updated.pin.note, 'Owner confirmed');
  assert.equal(updated.pin.label, 'confirmed');
  assert.equal(updated.pin.name, 'Blue Cafe');
  assert.equal(updated.pin.lat, 38.627);
  assert.equal(pins[1].note, '', 'the original list is unchanged');
  assert.equal(updatePin(pins, first.id, { label: 'bogus' }).pin.label, 'lead');
  assert.equal(updatePin(pins, first.id, { note: 'x'.repeat(maxNoteLength + 50) }).pin.note.length, maxNoteLength);
  assert.equal(updatePin(pins, 'missing', { note: 'x' }).pin, null);
  pins = updated.pins;

  const removed = removePin(pins, second.id);
  assert.equal(removed.removed.id, second.id);
  assert.equal(removed.index, 0);
  assert.deepEqual(removed.pins.map(pin => pin.id), [first.id]);
  assert.equal(removePin(pins, 'missing').removed, null);

  const restored = restorePin(removed.pins, removed.removed, removed.index);
  assert.equal(restored.status, 'restored');
  assert.deepEqual(restored.pins.map(pin => pin.id), [second.id, first.id]);
  const again = addPin(removed.pins, spot(10, 20)).pins;
  assert.equal(restorePin(again, removed.removed, removed.index).status, 'duplicate');
});

test('the case refuses pins past its limit', () => {
  const pins = [spot(1, 1), spot(2, 2)];
  assert.equal(addPin(pins, spot(3, 3), { limit: 2 }).status, 'full');
  assert.equal(restorePin(pins, spot(3, 3), 0, { limit: 2 }).status, 'full');
});

test('pins match by OSM element, or by spot to six decimals', () => {
  assert.equal(pinKey(cafe()), 'osm:node/42');
  assert.equal(pinKey(spot(1.23456789, 2)), 'pt:1.234568,2.000000');
  const pins = [spot(1.2345671, 2)];
  assert.ok(findDuplicate(pins, spot(1.2345674, 2)));
  assert.equal(findDuplicate(pins, spot(1.2346, 2)), undefined);
  assert.equal(findDuplicate([cafe()], createPin({ name: 'Plain point', lat: 38.627, lon: -90.1994 })), undefined);
});

test('the case survives a save and load round trip', () => {
  const storage = memoryStorage();
  const pins = [cafe(), spot(-33.86, 151.21)];
  pins[0] = { ...pins[0], note: 'Line one\nLine two <b>not markup</b>', label: 'ruled-out' };
  assert.equal(saveCase(storage, pins), true);
  const stored = JSON.parse(storage.getItem(caseStorageKey));
  assert.equal(stored.version, 1);
  const loaded = loadCase(storage);
  assert.equal(loaded.status, 'ok');
  assert.deepEqual(loaded.pins, pins);
  assert.equal(storage.getItem(caseBackupKey), null);
});

test('empty, corrupt and unavailable storage load safely', () => {
  assert.deepEqual(loadCase(memoryStorage()), { pins: [], status: 'empty', dropped: 0, backedUp: false });

  for (const text of ['{not json', '[]', 'null', '{"version":2,"pins":[]}', '{"version":1,"pins":{}}', '"text"']) {
    const storage = memoryStorage({ [caseStorageKey]: text });
    const loaded = loadCase(storage);
    assert.equal(loaded.status, 'unreadable', text);
    assert.deepEqual(loaded.pins, []);
    assert.equal(storage.getItem(caseBackupKey), text, 'the unreadable data is kept');
  }

  const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(loadCase(throwing).status, 'unavailable');
  assert.equal(saveCase(throwing, [cafe()]), false);
});

test('damaged pins are dropped one by one', () => {
  const good = cafe();
  const text = JSON.stringify({ version: 1, pins: [
    good,
    { ...good, id: 'other', name: 'Duplicate element' },
    { ...spot(1, 1), lat: 91 },
    { ...spot(2, 2), label: 'maybe' },
    { ...spot(3, 3), created: 'yesterday' },
    { ...spot(4, 4), id: 'bad id!' },
    { ...spot(5, 5), osm: { type: 'area', id: 1 } },
    { ...spot(6, 6), note: 7 },
    'a string',
    null,
    spot(7, 7)
  ] });
  const storage = memoryStorage({ [caseStorageKey]: text });
  const loaded = loadCase(storage);
  assert.equal(loaded.status, 'partial');
  assert.equal(loaded.dropped, 9);
  assert.deepEqual(loaded.pins.map(pin => pin.name), ['Blue Cafe', 'Point 7, 7']);
  assert.equal(storage.getItem(caseBackupKey), text);
  assert.equal(normalizePin({ ...good, extra: '<script>' }).extra, undefined);
});

test('export writes a marked GeoJSON FeatureCollection', () => {
  const pin = { ...cafe(), note: 'Matches the awning', label: 'confirmed' };
  const data = caseToGeoJSON([pin, spot(1, 2)], { exported: new Date('2026-12-16T12:00:00Z') });
  assert.equal(data.type, 'FeatureCollection');
  assert.deepEqual(data.atlasQueryCase, { version: 1, exported: '2026-12-16T12:00:00.000Z' });
  const [feature, plain] = data.features;
  assert.deepEqual(feature.geometry, { type: 'Point', coordinates: [-90.1994, 38.627] });
  assert.equal(feature.id, pin.id);
  assert.equal(feature.properties.label_name, 'Confirmed');
  assert.equal(feature.properties.osm_url, 'https://www.openstreetmap.org/node/42');
  assert.equal(feature.properties.note, 'Matches the awning');
  assert.equal(plain.properties.osm_type, null);
  assert.equal(plain.properties.osm_url, null);
  assert.equal(caseFileName(new Date(2026, 0, 5)), 'atlas-case-2026-01-05.geojson');
});

test('an exported case imports back unchanged', () => {
  const pins = [{ ...cafe(), note: 'n', label: 'ruled-out' }, spot(-1.5, 36.8)];
  const { pins: imported } = parseCaseFile(JSON.stringify(caseToGeoJSON(pins)));
  assert.deepEqual(imported, pins);
});

test('import rejects anything that is not a valid case file', () => {
  const valid = caseToGeoJSON([cafe(), spot(1, 2)]);
  const variant = change => {
    const copy = structuredClone(valid);
    change(copy);
    return JSON.stringify(copy);
  };
  const cases = [
    ['{oops', /not valid JSON/],
    ['[]', /FeatureCollection/],
    [JSON.stringify({ type: 'FeatureCollection', features: [] }), /not an Atlas Query case/],
    [variant(data => { data.atlasQueryCase.version = 2; }), /newer version/],
    [variant(data => { data.atlasQueryCase.version = '1'; }), /unknown version/],
    [variant(data => { data.features[1].geometry.type = 'LineString'; }), /Pin 2 is not a point/],
    [variant(data => { data.features[0].geometry.coordinates = [200, 10]; }), /Pin 1 has coordinates out of range/],
    [variant(data => { data.features[0].geometry.coordinates = [1, 2, 3]; }), /Pin 1 is not a point/],
    [variant(data => { data.features[0].properties.name = ''; }), /Pin 1 has no name/],
    [variant(data => { data.features[0].properties.note = null; }), /Pin 1 has no note text/],
    [variant(data => { data.features[0].properties.note = 'x'.repeat(maxNoteLength + 1); }), /note longer/],
    [variant(data => { data.features[0].properties.label = 'suspect'; }), /unknown label/],
    [variant(data => { data.features[0].properties.created = 'soon'; }), /creation time/],
    [variant(data => { data.features[0].properties.osm_id = null; }), /incomplete OpenStreetMap reference/],
    [variant(data => { data.features[0].properties.osm_type = 'area'; }), /invalid OpenStreetMap reference/],
    [variant(data => { data.features[0].properties.osm_id = 1.5; }), /invalid OpenStreetMap reference/],
    [variant(data => { data.features[0].id = 'has spaces'; }), /no valid id/],
    [variant(data => { delete data.features[0].properties; }), /no properties/],
    [variant(data => { data.features[0] = 'feature'; }), /Pin 1 is not a GeoJSON feature/],
    [variant(data => { data.features = Array.from({ length: maxPins + 1 }, () => data.features[0]); }), /more than/],
    ['x'.repeat(2_000_001), /too large/]
  ];
  for (const [text, message] of cases) {
    assert.throws(() => parseCaseFile(text), error => error instanceof CaseImportError && message.test(error.message), String(message));
  }
  assert.throws(() => parseCaseFile(undefined), CaseImportError);
});

test('import merges new pins and skips duplicates', () => {
  const existing = [spot(5, 5, '2026-12-05T00:00:00Z'), cafe()];
  const sameElement = { ...cafe(), id: 'pin-from-elsewhere', note: 'their copy' };
  const fresh = spot(6, 6, '2026-12-03T00:00:00Z');
  const repeated = { ...fresh, id: 'pin-repeat' };
  const result = mergePins(existing, [sameElement, fresh, repeated, existing[0]]);
  assert.deepEqual(result.added.map(pin => pin.id), [fresh.id]);
  assert.equal(result.duplicates, 3);
  assert.equal(result.overLimit, 0);
  assert.deepEqual(result.pins.map(pin => pin.name), ['Point 5, 5', 'Point 6, 6', 'Blue Cafe']);
  assert.equal(result.pins.find(pin => pin.osm).note, '', 'the existing pin keeps its own note');
});

test('import gives a new id to a different pin with a taken id, and respects the limit', () => {
  const existing = [spot(1, 1)];
  const clash = { ...spot(2, 2), id: existing[0].id };
  const result = mergePins(existing, [clash], { random: () => 0, now: 0 });
  assert.equal(result.added.length, 1);
  assert.notEqual(result.added[0].id, existing[0].id);
  const twice = mergePins(result.pins, [{ ...spot(3, 3), id: existing[0].id }, { ...spot(4, 4), id: existing[0].id }], { random: () => 0, now: 0 });
  assert.equal(new Set(twice.pins.map(pin => pin.id)).size, 4);

  const limited = mergePins([spot(1, 1)], [spot(2, 2), spot(3, 3)], { limit: 2 });
  assert.equal(limited.added.length, 1);
  assert.equal(limited.overLimit, 1);
});

test('stored text round-trips through serializeCase and parseStoredCase', () => {
  const pins = [spot(1, 2), cafe()];
  assert.deepEqual(parseStoredCase(serializeCase(pins)), { pins, status: 'ok', dropped: 0 });
  assert.equal(parseStoredCase(null).status, 'empty');
});
