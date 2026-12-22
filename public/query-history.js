// Query history kept in the browser: the list logic, free of the DOM and of localStorage so it can be tested in Node.
// Version 2 stores { version: 2, entries } under its own key. Version 1 was a bare array of the same entries,
// newest first, capped at 15; it is read once, copied into version 2 and then removed by the caller.

import { foldText } from './result-filter.js';

export const historyStorageKey = 'atlas-query-history-v2';
export const legacyHistoryKey = 'atlas-query-history-v1';
// Unpinned entries kept; pinned entries never count against it.
export const historyLimit = 15;
// Pinned entries kept at most, so storage stays bounded.
export const pinLimit = 50;

const minute = 60000;
const hour = 60 * minute;
const day = 24 * hour;

// Returns a clean copy of a stored entry, or null when it is not one Atlas Query can reopen.
export function normalizeHistoryEntry(item) {
  if (!item || typeof item !== 'object' || !Number.isFinite(item.time)) return null;
  const clue = Boolean(item.generated?.clue);
  if (clue ? !Array.isArray(item.generated.plan?.targets) : typeof item.source !== 'string') return null;
  const entry = { time: item.time };
  if (!clue) {
    entry.source = item.source;
    if (typeof item.description === 'string' && item.description) entry.description = item.description;
  }
  if (item.generated != null) entry.generated = item.generated;
  if (item.pinned === true) entry.pinned = true;
  return entry;
}

// Two entries with the same key are the same search: the same Overpass QL, or the same clue plan and scope.
export function historyEntryKey(entry) {
  const { generated } = entry;
  return generated?.clue
    ? `clue:${generated.world ? 'world' : 'map'}:${JSON.stringify(generated.plan)}`
    : `ql:${entry.source.trim()}`;
}

// Pinned entries first, each group newest first, one entry per key, and at most `limit` unpinned entries.
export function orderHistory(entries, limit = historyLimit) {
  const byKey = new Map();
  for (const entry of entries) {
    const key = historyEntryKey(entry);
    const kept = byKey.get(key);
    if (!kept) {
      byKey.set(key, entry);
      continue;
    }
    const newer = entry.time > kept.time ? entry : kept;
    byKey.set(key, kept.pinned || entry.pinned ? { ...newer, pinned: true } : newer);
  }
  const sorted = [...byKey.values()].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.time - a.time);
  const pinned = sorted.filter(entry => entry.pinned).slice(0, pinLimit);
  return [...pinned, ...sorted.filter(entry => !entry.pinned).slice(0, limit)];
}

const parse = text => {
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const clean = list => Array.isArray(list) ? orderHistory(list.map(normalizeHistoryEntry).filter(Boolean)) : null;

// Reads the stored text of both keys. `migrated` is true when the entries came from version 1 (or version 2 was
// unreadable) and should be written back under the version 2 key.
export function loadHistory(storedText, legacyText) {
  const stored = parse(storedText);
  const current = clean(Array.isArray(stored) ? stored : stored?.entries);
  if (current) return { entries: current, migrated: false };
  const legacy = clean(parse(legacyText));
  return { entries: legacy ?? [], migrated: Boolean(legacy?.length) };
}

export function serializeHistory(entries) {
  return JSON.stringify({ version: 2, entries });
}

// Running a search again moves its entry to the top with the new time, keeping its pin.
export function addHistoryEntry(entries, item, limit = historyLimit) {
  const entry = normalizeHistoryEntry(item);
  if (!entry) return orderHistory(entries, limit);
  const key = historyEntryKey(entry);
  const existing = entries.find(other => historyEntryKey(other) === key);
  if (existing?.pinned) entry.pinned = true;
  return orderHistory([entry, ...entries.filter(other => historyEntryKey(other) !== key)], limit);
}

export function removeHistoryEntry(entries, key) {
  return entries.filter(entry => historyEntryKey(entry) !== key);
}

export const canPin = entries => entries.filter(entry => entry.pinned).length < pinLimit;

// Pins or unpins one entry. Pinning past pinLimit leaves the list unchanged. Unpinning can push the oldest
// unpinned entry past the limit, so the list is ordered and capped again.
export function setHistoryPin(entries, key, pinned) {
  if (pinned && !canPin(entries)) return entries;
  return orderHistory(entries.map(entry => {
    if (historyEntryKey(entry) !== key) return entry;
    const { pinned: _, ...rest } = entry;
    return pinned ? { ...rest, pinned: true } : rest;
  }));
}

export function clearUnpinned(entries) {
  return entries.filter(entry => entry.pinned);
}


// Every string value in a clue plan, such as tag keys and values and place names.
function planText(value, depth = 0) {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object' || depth > 6) return [];
  return Object.values(value).flatMap(item => planText(item, depth + 1));
}

// Keeps entries whose description, query text, shown label or clue plan contain every word typed, ignoring
// case and accents the way the results filter does, so "lodz" finds Łódź and "strasse" finds Straße.
// `label` returns the text the list shows for an entry.
export function filterHistory(entries, text, label = () => '') {
  const words = foldText(text).split(/\s+/).filter(Boolean);
  if (!words.length) return entries;
  return entries.filter(entry => {
    const haystack = foldText([
      entry.description ?? '', entry.source ?? '', label(entry) ?? '', ...planText(entry.generated?.plan)
    ].join('\n'));
    return words.every(word => haystack.includes(word));
  });
}

const startOfDay = time => {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

// "Just now", "5 min ago", "3 hr ago" (same day), "Yesterday", "4 days ago", then a short date. Days are local
// calendar days, so an entry from 11 PM reads "Yesterday" at 1 AM.
export function relativeTime(time, now = Date.now(), locale = undefined) {
  const elapsed = now - time;
  if (elapsed < minute) return 'Just now';
  if (elapsed < hour) return `${Math.floor(elapsed / minute)} min ago`;
  const days = Math.round((startOfDay(now) - startOfDay(time)) / day);
  if (days === 0) return `${Math.floor(elapsed / hour)} hr ago`;
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  const sameYear = new Date(time).getFullYear() === new Date(now).getFullYear();
  return new Date(time).toLocaleDateString(locale, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

// Splits the shown entries under day headings: Pinned first, then Today, Yesterday, Past 7 days (the 5 days
// before yesterday) and Older, by the viewer's local calendar days. Empty groups are left out and each group keeps
// the list's order, so the dialog reads top to bottom the same as before, with headings between.
export const historyGroupLabels = { pinned: 'Pinned', today: 'Today', yesterday: 'Yesterday', week: 'Past 7 days', older: 'Older' };

export function historyGroup(entry, now = Date.now()) {
  if (entry.pinned) return 'pinned';
  const days = Math.round((startOfDay(now) - startOfDay(entry.time)) / day);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : days < 7 ? 'week' : 'older';
}

export function groupHistory(entries, now = Date.now()) {
  const groups = new Map();
  for (const entry of entries) {
    const key = historyGroup(entry, now);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return Object.keys(historyGroupLabels).filter(key => groups.has(key))
    .map(key => ({ key, label: historyGroupLabels[key], entries: groups.get(key) }));
}
