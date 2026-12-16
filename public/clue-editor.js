import { maxQueryConstraints, planConstraints } from './query-plan.js';

const tag = (type, key, value) => [{ type, filters: [{ key, op: 'equals', value, end: null }] }];
const presets = {
  Church: [{ type: 'nwr', filters: [
    { key: 'amenity', op: 'equals', value: 'place_of_worship', end: null },
    { key: 'religion', op: 'equals', value: 'christian', end: null }
  ] }],
  Roundabout: tag('way', 'junction', 'roundabout'),
  River: tag('way', 'waterway', 'river'),
  'Railway track': tag('way', 'railway', 'rail'),
  Café: tag('nwr', 'amenity', 'cafe'),
  Library: tag('nwr', 'amenity', 'library'),
  Motorway: tag('way', 'highway', 'motorway'),
  Park: tag('nwr', 'leisure', 'park'),
  'Bus stop': tag('node', 'highway', 'bus_stop'),
  'Railway station': tag('nwr', 'railway', 'station')
};
const defaultPlan = { scope: 'viewport', place: null, targets: [], nearby: null, constraints: [], output: 'geom', limit: null };
const sameFilter = (left, right) => left.key === right.key && left.op === right.op && left.value === right.value && left.end === right.end;

export function describeClueFeature(selections) {
  if (!selections.length) return '';
  const preset = Object.entries(presets).find(([, [match]]) => {
    const [first] = selections;
    return selections.length === 1 && first.type === match.type && first.filters.length === match.filters.length &&
      first.filters.every(filter => match.filters.some(alias => sameFilter(filter, alias)));
  });
  if (preset) return preset[0];
  return selections.map(({ type, filters }) => type + ' ' + filters.map(({ key, op, value, end }) => {
    if (op === 'exists') return key;
    if (op === 'missing') return '!' + key;
    if (op === 'number_range') return `${key}=${value}–${end}`;
    return `${key}${op === 'not_equals' ? '!=' : op === 'prefix' ? ' starts with ' : '='}${value}`;
  }).join(' + ')).join(' or ');
}

const typePattern = '(?:node|way|relation|nw|nr|wr|nwr)';
const keyPattern = '[A-Za-z0-9_.:-]{1,80}';
const filterStart = new RegExp(`^!?${keyPattern}(?:\\s*!?=|\\s+starts with\\s|$)`);

function readFilter(text, typed) {
  let match;
  if ((match = new RegExp(`^!(${keyPattern})$`).exec(text))) return { key: match[1], op: 'missing', value: null, end: null };
  if ((match = new RegExp(`^(${keyPattern})\\s+starts with\\s+(.+)$`).exec(text))) return { key: match[1], op: 'prefix', value: match[2], end: null };
  if ((match = new RegExp(`^(${keyPattern})\\s*!=\\s*(.+)$`).exec(text))) return { key: match[1], op: 'not_equals', value: match[2], end: null };
  if ((match = /^(addr:housenumber)\s*=\s*(\d+)\s*–\s*(\d+)$/.exec(text))) return { key: match[1], op: 'number_range', value: match[2], end: match[3] };
  if ((match = new RegExp(`^(${keyPattern})\\s*=\\s*(.+)$`).exec(text))) return { key: match[1], op: 'equals', value: match[2], end: null };
  // A bare key means "has this tag" only after an element type, so a typo such as "fountain" isn't read as a tag.
  if (typed && (match = new RegExp(`^(${keyPattern})$`).exec(text))) return { key: match[1], op: 'exists', value: null, end: null };
  return null;
}

// Preset names match without regard to case or accents, so "cafe" picks the Café preset.
const presetKey = name => name.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();

// Reads the text describeClueFeature writes: alternatives joined by " or ", each starting with its element type,
// and filters joined by " + ". An alternative typed without an element type is read as nwr, so "amenity=cafe or
// amenity=bar" is two alternatives. A value can itself hold " or " or " + " when the next words don't start a new one.
export function parseClueFeature(text) {
  const value = String(text ?? '').trim();
  const preset = Object.entries(presets).find(([name]) => presetKey(name) === presetKey(value));
  if (preset) return preset[1];
  const alternatives = value.split(new RegExp(`\\s+or\\s+(?=${typePattern}\\s|${keyPattern}(?:\\s*!?=|\\s+starts with\\s))`));
  const selections = alternatives.map(alternative => {
    const typed = new RegExp(`^(${typePattern})\\s+(.+)$`).exec(alternative);
    const parts = [];
    for (const part of (typed ? typed[2] : alternative).split(' + ')) {
      if (parts.length && !filterStart.test(part.trim())) parts[parts.length - 1] += ' + ' + part;
      else parts.push(part);
    }
    const filters = parts.map(part => readFilter(part.trim(), Boolean(typed)));
    if (!filters.length || filters.includes(null)) return null;
    return { type: typed ? typed[1] : 'nwr', filters };
  });
  if (!value || selections.includes(null)) throw new Error('Choose a feature preset or enter an OpenStreetMap tag such as waterway=river.');
  return selections;
}

function readFeature(text, original, selections) {
  const value = text.trim();
  if (value && value === original) return selections;
  return parseClueFeature(value);
}

function select(label, values, current) {
  const input = document.createElement('select');
  input.setAttribute('aria-label', label);
  for (const [value, text] of values) input.add(new Option(text, value));
  input.value = current;
  return input;
}

export function createClueEditor(panel, onChange) {
  const target = panel.querySelector('#clue-target');
  const list = panel.querySelector('#clue-rows');
  const add = panel.querySelector('#add-clue');
  const choices = panel.querySelector('#clue-features');
  for (const name of Object.keys(presets)) choices.append(new Option(name));

  let base = defaultPlan;
  let originalTarget = '';
  let rows = [];

  function addRow(constraint = {}, focus = false) {
    const row = document.createElement('div');
    row.className = 'clue-row';

    const original = describeClueFeature(constraint.anchors ?? []);
    const feature = document.createElement('input');
    feature.type = 'text';
    feature.setAttribute('list', 'clue-features');
    feature.setAttribute('aria-label', 'Clue feature');
    feature.placeholder = 'Feature or key=value';
    feature.value = original;

    const distance = document.createElement('input');
    distance.type = 'number';
    distance.min = '0';
    distance.step = 'any';
    distance.setAttribute('aria-label', 'Clue distance');
    distance.placeholder = 'Distance';
    distance.value = constraint.distance ?? '';

    const unit = select('Distance unit', [['m', 'm'], ['km', 'km'], ['mi', 'mi'], ['ft', 'ft']], constraint.unit ?? 'm');
    const mode = select('Clue condition', [['near', 'Near'], ['far', 'Far']], constraint.mode ?? 'near');

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn icon-btn';
    remove.setAttribute('aria-label', 'Remove clue');
    remove.title = 'Remove clue';
    remove.textContent = '×';
    const entry = { feature, original, distance, unit, mode, selections: constraint.anchors ?? [] };
    remove.addEventListener('click', () => {
      rows = rows.filter(item => item !== entry);
      row.remove();
      add.disabled = false;
      add.focus();
      onChange();
    });

    rows.push(entry);
    row.append(feature, mode, distance, unit, remove);
    list.append(row);
    add.disabled = rows.length >= maxQueryConstraints;
    if (focus) feature.focus();
  }

  add.addEventListener('click', () => {
    if (rows.length >= maxQueryConstraints) return;
    addRow({}, true);
    onChange();
  });
  panel.addEventListener('change', onChange);

  return {
    load(plan = defaultPlan) {
      base = plan;
      originalTarget = describeClueFeature(plan.targets);
      target.value = originalTarget;
      list.replaceChildren();
      rows = [];
      for (const constraint of planConstraints(plan)) addRow(constraint);
      add.disabled = rows.length >= maxQueryConstraints;
    },
    read() {
      if (!target.value.trim()) throw new Error('Choose the candidate feature to look for.');
      const targets = readFeature(target.value, originalTarget, base.targets);
      const constraints = rows.map(({ feature, original, distance, unit, mode, selections }) => ({
        anchors: readFeature(feature.value, original, selections),
        distance: Number(distance.value), unit: unit.value, mode: mode.value
      }));
      return { ...base, nearby: null, targets, constraints };
    }
  };
}
