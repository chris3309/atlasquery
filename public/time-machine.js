// Time machine: runs a query against OpenStreetMap as it was on a past date, using Overpass attic data,
// and compares a past result with today's result element by element.

// Overpass keeps history from the 2012 license change onward. Earlier dates return no data.
export const firstHistoryDate = '2012-09-13';
export const historyModes = ['now', 'asof', 'since'];

const settingsPattern = /^(?:\s*\[(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\]"'])*\])+/;
const leadingPattern = /^(?:\s+|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;
const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const osmTypes = new Set(['node', 'way', 'relation']);

function isoDay(date) {
  return date.toISOString().slice(0, 10);
}

// The viewer's own calendar day, which is the latest day the date picker offers and how a photo's capture
// day is read. East of UTC it starts hours before the UTC day does.
function localDay(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

// Reads a YYYY-MM-DD date from a date input and returns the Overpass timestamp for midnight UTC.
// The viewer's today is accepted even while its midnight UTC is still a few hours ahead, as the date picker offers it.
export function historyTimestamp(text, today = new Date()) {
  const match = datePattern.exec(String(text ?? '').trim());
  if (!match) throw new Error('Choose a date for the time machine.');
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (isoDay(date) !== match[0]) throw new Error('Choose a real calendar date for the time machine.');
  if (match[0] < firstHistoryDate) throw new Error('OpenStreetMap history in Overpass starts on September 13, 2012. Choose a later date.');
  if (match[0] > localDay(today)) throw new Error('Choose a date in the past for the time machine.');
  return `${match[0]}T00:00:00Z`;
}

// Puts a [date:"…"] global setting into a prepared Overpass QL query, replacing any date it already has.
export function withHistoryDate(query, timestamp) {
  requireTimestamp(timestamp);
  const leading = query.match(leadingPattern)[0];
  const body = query.slice(leading.length);
  const settings = body.match(settingsPattern)?.[0] ?? '';
  if (/\[\s*a?diff\s*:/i.test(settings)) throw new Error('Remove the [diff:] or [adiff:] setting to use the time machine.');
  const kept = settings.replace(/\[\s*date\s*:(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\]"'])*\]/gi, '');
  const date = `[date:"${timestamp}"]`;
  return leading + (settings ? kept + date + body.slice(settings.length) : `${date};` + body);
}

function requireTimestamp(timestamp) {
  if (!/^\d{4}-\d{2}-\d{2}T00:00:00Z$/.test(timestamp ?? '')) throw new Error('Choose a date for the time machine.');
}

const isRecord = item => osmTypes.has(item?.type) && Number.isInteger(item.id);
const keyFor = item => `${item.type}/${item.id}`;

export function countTotal(response) {
  const elements = response?.elements ?? [];
  const summary = elements.length === 1 && elements[0].type === 'count' ? elements[0].tags?.total : null;
  return summary != null && /^\d+$/.test(String(summary)) ? Number(summary) : null;
}

// A stable text form of what a result shows: its tags and its location or shape.
function fingerprint(item) {
  const sorted = value => Array.isArray(value) ? value.map(sorted)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]))
      : value;
  const { tags, lat, lon, center, geometry, members, nodes, bounds } = item;
  return JSON.stringify(sorted({ tags: tags ?? {}, lat, lon, center, geometry, members, nodes, bounds }));
}

// Overpass sorts output by element type, then id, before applying an output limit such as "out geom 1000".
const typeRank = { node: 0, way: 1, relation: 2 };
const sortKey = item => [typeRank[item.type], item.id];
const before = (left, right) => left[0] - right[0] || left[1] - right[1];

// The last record a side returned, when that side stopped at the output limit. Past it, the side's data is unknown.
function cutoffFor(records, limit) {
  if (!limit || records.length < limit) return null;
  return records.map(sortKey).reduce((last, key) => before(last, key) < 0 ? key : last);
}

// Compares a past result with today's. Returns today's elements, then elements that no longer match,
// and a change label for each: added, removed, changed, or unchanged. When either side stopped at the
// output limit, only records up to where both sides are complete are compared, and truncated is true.
export function compareResults(past, now, { limit = null } = {}) {
  const pastTotal = countTotal(past);
  const nowTotal = countTotal(now);
  if (pastTotal != null || nowTotal != null) {
    return { countOnly: true, pastTotal, nowTotal, elements: now?.elements ?? [], changes: new Map(), counts: null };
  }
  const pastRecords = (past?.elements ?? []).filter(isRecord);
  const nowRecords = (now?.elements ?? []).filter(isRecord);
  const cutoffs = [cutoffFor(pastRecords, limit), cutoffFor(nowRecords, limit)].filter(Boolean);
  const cutoff = cutoffs.length ? cutoffs.reduce((first, key) => before(key, first) < 0 ? key : first) : null;
  const comparable = item => !cutoff || before(sortKey(item), cutoff) <= 0;
  const earlier = new Map(pastRecords.map(item => [keyFor(item), item]));
  const changes = new Map();
  const counts = { added: 0, removed: 0, changed: 0, unchanged: 0 };
  const elements = [];
  for (const item of now?.elements ?? []) {
    elements.push(item);
    if (!isRecord(item) || !comparable(item)) continue;
    const key = keyFor(item);
    if (changes.has(key)) continue;
    const old = earlier.get(key);
    const change = !old ? 'added' : fingerprint(old) === fingerprint(item) ? 'unchanged' : 'changed';
    changes.set(key, change);
    counts[change]++;
  }
  for (const [key, item] of earlier) {
    if (changes.has(key) || !comparable(item)) continue;
    elements.push(item);
    changes.set(key, 'removed');
    counts.removed++;
  }
  return { countOnly: false, elements, changes, counts, truncated: Boolean(cutoff) };
}

// The elements that exist today: a comparison also lists gone ones, which a density map should not count.
export function presentElements(elements, changes) {
  return elements.filter(item => osmTypes.has(item?.type) && item.id != null && changes?.get(keyFor(item)) !== 'removed');
}

export const changeOrder = { added: 0, removed: 1, changed: 2, unchanged: 3 };
export const changeLabels = { added: 'Added', removed: 'Gone', changed: 'Changed', unchanged: 'Same' };

export function describeComparison({ countOnly, pastTotal, nowTotal, counts, truncated }, day) {
  const since = formatDay(day);
  if (countOnly) {
    if (pastTotal == null || nowTotal == null) return `Could not compare counts with ${since}.`;
    const difference = nowTotal - pastTotal;
    const trend = difference === 0 ? 'no change' : `${difference > 0 ? '+' : '−'}${Math.abs(difference).toLocaleString()}`;
    return `${pastTotal.toLocaleString()} on ${since}, ${nowTotal.toLocaleString()} now (${trend}).`;
  }
  const parts = [
    `${counts.added.toLocaleString()} added`,
    `${counts.removed.toLocaleString()} gone or no longer matching`,
    `${counts.changed.toLocaleString()} changed`,
    `${counts.unchanged.toLocaleString()} the same`
  ];
  const partial = truncated ? ' The output limit was reached, so only the matches both searches returned in full were compared. Narrow the search for complete counts.' : '';
  return `Since ${since}: ${parts.join(', ')}.${partial}`;
}

export function formatDay(day) {
  const match = datePattern.exec(String(day ?? '').slice(0, 10));
  if (!match) return String(day ?? '');
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
    .toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}
