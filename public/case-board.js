// Case board: saved pins with notes that outlive a single search. Pure data logic only, so it can be
// tested in Node: creating and editing pins, saving them to browser storage, and exporting and
// importing a case as GeoJSON. case-panel.js wires this to the sidebar panel and the map.

export const caseStorageKey = 'atlas-query-case-v1';
// Unreadable saved data is copied here before the case can overwrite it, so it is not lost silently.
export const caseBackupKey = 'atlas-query-case-v1-unreadable';
export const caseVersion = 1;
export const maxPins = 500;
export const maxNameLength = 200;
export const maxTagLength = 300;
export const maxNoteLength = 4000;
export const maxImportBytes = 2_000_000;

export const caseLabels = [
  { key: 'lead', name: 'Lead', color: '#ffc857' },
  { key: 'confirmed', name: 'Confirmed', color: '#7be38f' },
  { key: 'ruled-out', name: 'Ruled out', color: '#8aa0ad' }
];
export const defaultLabel = 'lead';

const labelKeys = new Set(caseLabels.map(label => label.key));
const osmTypes = new Set(['node', 'way', 'relation']);
const idPattern = /^[A-Za-z0-9_-]{1,64}$/;

export const labelFor = key => caseLabels.find(label => label.key === key) ?? caseLabels[0];

const isObject = value => value != null && typeof value === 'object' && !Array.isArray(value);
const round = (value, digits = 7) => Number(value.toFixed(digits));
const wrapLon = lon => (lon >= -180 && lon <= 180 ? lon : ((lon + 180) % 360 + 360) % 360 - 180);

export function makePinId(now = Date.now(), random = Math.random) {
  const suffix = Math.floor(random() * 36 ** 6).toString(36).padStart(6, '0');
  return `pin-${Math.max(0, Math.floor(now)).toString(36)}-${suffix}`;
}

function validOsm(osm) {
  return isObject(osm) && osmTypes.has(osm.type) && Number.isSafeInteger(osm.id) && osm.id > 0;
}

// Checks one stored pin and returns a clean copy, or null when anything is missing or out of range.
export function normalizePin(raw) {
  if (!isObject(raw)) return null;
  const { id, name, lat, lon, osm = null, tag = '', note = '', label, created } = raw;
  if (typeof id !== 'string' || !idPattern.test(id)) return null;
  if (typeof name !== 'string' || !name.trim() || name.length > maxNameLength) return null;
  if (typeof lat !== 'number' || !Number.isFinite(lat) || Math.abs(lat) > 90) return null;
  if (typeof lon !== 'number' || !Number.isFinite(lon) || Math.abs(lon) > 180) return null;
  if (osm !== null && !validOsm(osm)) return null;
  if (typeof tag !== 'string' || tag.length > maxTagLength) return null;
  if (typeof note !== 'string' || note.length > maxNoteLength) return null;
  if (!labelKeys.has(label)) return null;
  const time = typeof created === 'string' ? Date.parse(created) : NaN;
  if (!Number.isFinite(time)) return null;
  return {
    id,
    name: name.trim(),
    lat: round(lat),
    lon: round(lon),
    osm: osm ? { type: osm.type, id: osm.id } : null,
    tag,
    note,
    label,
    created: new Date(time).toISOString()
  };
}

// A new pin from a result or a map point. Throws when the location is unusable.
export function createPin({ name, lat, lon, osm = null, tag = '', note = '', label = defaultLabel }, { now = Date.now(), random = Math.random } = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90) throw new Error('A pin needs a valid location.');
  const cleanName = String(name ?? '').trim().slice(0, maxNameLength) || 'Pinned point';
  const pin = normalizePin({
    id: makePinId(now, random),
    name: cleanName,
    lat,
    lon: wrapLon(lon),
    osm: validOsm(osm) ? osm : null,
    tag: typeof tag === 'string' && tag !== '—' ? tag.slice(0, maxTagLength) : '',
    note: String(note ?? '').slice(0, maxNoteLength),
    label: labelKeys.has(label) ? label : defaultLabel,
    created: new Date(now).toISOString()
  });
  if (!pin) throw new Error('A pin needs a valid location.');
  return pin;
}

// Two pins are the same when they name the same OSM element, or, without one, the same spot to
// about 10 cm.
export function pinKey(pin) {
  return pin.osm ? `osm:${pin.osm.type}/${pin.osm.id}` : `pt:${pin.lat.toFixed(6)},${pin.lon.toFixed(6)}`;
}

export function findDuplicate(pins, candidate) {
  const key = pinKey(candidate);
  return pins.find(pin => pinKey(pin) === key);
}

const newestFirst = (a, b) => Date.parse(b.created) - Date.parse(a.created);

// Adds a pin at the top of the list. Returns the new list and what happened.
export function addPin(pins, pin, { limit = maxPins } = {}) {
  const existing = findDuplicate(pins, pin);
  if (existing) return { pins, status: 'duplicate', pin: existing };
  if (pins.length >= limit) return { pins, status: 'full', pin: null };
  return { pins: [pin, ...pins], status: 'added', pin };
}

// Changes a pin's note or label. Other fields are fixed once a pin is made.
export function updatePin(pins, id, changes = {}) {
  const index = pins.findIndex(pin => pin.id === id);
  if (index < 0) return { pins, pin: null };
  const next = { ...pins[index] };
  if (typeof changes.note === 'string') next.note = changes.note.slice(0, maxNoteLength);
  if (labelKeys.has(changes.label)) next.label = changes.label;
  const list = pins.slice();
  list[index] = next;
  return { pins: list, pin: next };
}

export function removePin(pins, id) {
  const index = pins.findIndex(pin => pin.id === id);
  if (index < 0) return { pins, removed: null, index: -1 };
  return { pins: [...pins.slice(0, index), ...pins.slice(index + 1)], removed: pins[index], index };
}

// Undo for a delete: puts the pin back where it was, unless the same pin was added again meanwhile.
export function restorePin(pins, removed, index, { limit = maxPins } = {}) {
  if (!removed) return { pins, status: 'missing' };
  if (findDuplicate(pins, removed) || pins.some(pin => pin.id === removed.id)) return { pins, status: 'duplicate' };
  if (pins.length >= limit) return { pins, status: 'full' };
  const at = Math.min(Math.max(0, index), pins.length);
  return { pins: [...pins.slice(0, at), removed, ...pins.slice(at)], status: 'restored' };
}

export function serializeCase(pins) {
  return JSON.stringify({ version: caseVersion, pins });
}

// Reads the stored case. Damaged pins are left out one by one; anything else unexpected makes the
// whole value unreadable. status: empty, ok, partial (some pins dropped) or unreadable.
export function parseStoredCase(text) {
  if (text == null || text === '') return { pins: [], status: 'empty', dropped: 0 };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { pins: [], status: 'unreadable', dropped: 0 };
  }
  if (!isObject(data) || data.version !== caseVersion || !Array.isArray(data.pins)) return { pins: [], status: 'unreadable', dropped: 0 };
  const pins = [];
  const keys = new Set();
  const ids = new Set();
  let dropped = 0;
  for (const raw of data.pins) {
    const pin = normalizePin(raw);
    if (!pin || keys.has(pinKey(pin)) || ids.has(pin.id) || pins.length >= maxPins) {
      dropped++;
      continue;
    }
    keys.add(pinKey(pin));
    ids.add(pin.id);
    pins.push(pin);
  }
  return { pins, status: dropped ? 'partial' : 'ok', dropped };
}

// Loads the case from a Storage-like object. Unreadable or partly readable data is copied to the
// backup key first, since the next save replaces it. Storage that throws reports unavailable.
export function loadCase(storage) {
  let text;
  try {
    text = storage.getItem(caseStorageKey);
  } catch {
    return { pins: [], status: 'unavailable', dropped: 0, backedUp: false };
  }
  const result = parseStoredCase(text);
  let backedUp = false;
  if (result.status === 'unreadable' || result.status === 'partial') {
    try {
      storage.setItem(caseBackupKey, text);
      backedUp = true;
    } catch {
      // Nothing more can be done; the panel says the data could not be read.
    }
  }
  return { ...result, backedUp };
}

export function saveCase(storage, pins) {
  try {
    storage.setItem(caseStorageKey, serializeCase(pins));
    return true;
  } catch {
    return false;
  }
}

export function osmUrl(osm) {
  return osm ? `https://www.openstreetmap.org/${osm.type}/${osm.id}` : null;
}

// The case as a GeoJSON FeatureCollection of points. The atlasQueryCase member marks it as a case
// file for import; label_name, color and osm_url are for other tools and are ignored on import.
export function caseToGeoJSON(pins, { exported = new Date() } = {}) {
  return {
    type: 'FeatureCollection',
    atlasQueryCase: { version: caseVersion, exported: exported.toISOString() },
    attribution: 'Results © OpenStreetMap contributors, https://www.openstreetmap.org/copyright',
    features: pins.map(pin => ({
      type: 'Feature',
      id: pin.id,
      geometry: { type: 'Point', coordinates: [pin.lon, pin.lat] },
      properties: {
        name: pin.name,
        note: pin.note,
        label: pin.label,
        label_name: labelFor(pin.label).name,
        color: labelFor(pin.label).color,
        created: pin.created,
        osm_type: pin.osm?.type ?? null,
        osm_id: pin.osm?.id ?? null,
        osm_url: osmUrl(pin.osm),
        tag: pin.tag
      }
    }))
  };
}

export function caseFileName(date = new Date()) {
  const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  return `atlas-case-${day}.geojson`;
}

export class CaseImportError extends Error {}

function featureToPin(feature, number) {
  const fail = reason => { throw new CaseImportError(`Pin ${number} ${reason}.`); };
  if (!isObject(feature) || feature.type !== 'Feature') fail('is not a GeoJSON feature');
  const geometry = feature.geometry;
  if (!isObject(geometry) || geometry.type !== 'Point' || !Array.isArray(geometry.coordinates) || geometry.coordinates.length !== 2) fail('is not a point');
  const [lon, lat] = geometry.coordinates;
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) fail('has coordinates out of range');
  const properties = feature.properties;
  if (!isObject(properties)) fail('has no properties');
  const { name, note, label, created, osm_type: osmType = null, osm_id: osmId = null, tag = '' } = properties;
  if (typeof name !== 'string' || !name.trim()) fail('has no name');
  if (name.length > maxNameLength) fail('has a name that is too long');
  if (typeof note !== 'string') fail('has no note text');
  if (note.length > maxNoteLength) fail(`has a note longer than ${maxNoteLength.toLocaleString('en-US')} characters`);
  if (!labelKeys.has(label)) fail('has an unknown label');
  if (typeof created !== 'string' || !Number.isFinite(Date.parse(created))) fail('has no valid creation time');
  if ((osmType === null) !== (osmId === null)) fail('has an incomplete OpenStreetMap reference');
  const osm = osmType === null ? null : { type: osmType, id: osmId };
  if (osm && !validOsm(osm)) fail('has an invalid OpenStreetMap reference');
  if (typeof tag !== 'string' || tag.length > maxTagLength) fail('has an invalid tag');
  if (typeof feature.id !== 'string' || !idPattern.test(feature.id)) fail('has no valid id');
  const pin = normalizePin({ id: feature.id, name, lat, lon, osm, tag, note, label, created });
  if (!pin) fail('could not be read');
  return pin;
}

// Reads an exported case file. Any problem rejects the whole file with a message naming it, so a
// bad file never adds half of its pins.
export function parseCaseFile(text) {
  if (typeof text !== 'string') throw new CaseImportError('The file could not be read as text.');
  if (text.length > maxImportBytes) throw new CaseImportError('The file is too large for a case file.');
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new CaseImportError('The file is not valid JSON.');
  }
  if (!isObject(data) || data.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new CaseImportError('The file is not a GeoJSON FeatureCollection.');
  const marker = data.atlasQueryCase;
  if (!isObject(marker)) throw new CaseImportError('The file is not an Atlas Query case export.');
  if (marker.version !== caseVersion) throw new CaseImportError(Number.isInteger(marker.version) && marker.version > caseVersion ? 'The case file was made by a newer version of Atlas Query.' : 'The case file has an unknown version.');
  if (data.features.length > maxPins) throw new CaseImportError(`The case file has more than ${maxPins} pins.`);
  return { pins: data.features.map((feature, index) => featureToPin(feature, index + 1)) };
}

// Merges imported pins into the case, skipping any already there (or repeated in the file) and
// keeping the list newest first. A pin whose id is taken by a different pin gets a new id.
export function mergePins(existing, incoming, { limit = maxPins, now = Date.now(), random = Math.random } = {}) {
  const pins = existing.slice();
  const keys = new Set(pins.map(pinKey));
  const ids = new Set(pins.map(pin => pin.id));
  const added = [];
  let duplicates = 0;
  let overLimit = 0;
  for (const candidate of incoming) {
    if (keys.has(pinKey(candidate))) {
      duplicates++;
      continue;
    }
    if (pins.length >= limit) {
      overLimit++;
      continue;
    }
    let pin = candidate;
    for (let attempt = 0; ids.has(pin.id); attempt++) {
      const id = makePinId(now, random);
      pin = { ...pin, id: ids.has(id) ? `${id}-${attempt}` : id };
    }
    keys.add(pinKey(pin));
    ids.add(pin.id);
    pins.push(pin);
    added.push(pin);
  }
  pins.sort(newestFirst);
  return { pins, added, duplicates, overLimit };
}
