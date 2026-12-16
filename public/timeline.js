// Timeline scrubber logic: maps time machine days to positions on a horizontal track and back, builds
// the year and Wayback release ticks, snaps a click to a nearby release, and works out keyboard steps.
// Days are YYYY-MM-DD calendar days, counted in UTC so every day is exactly one step long.
import { firstHistoryDate } from './time-machine.js';

export const timelineStart = firstHistoryDate;
const dayMs = 86400000;
const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;

// A YYYY-MM-DD day, or null when the text is not a real calendar day.
export function readDay(text) {
  const match = datePattern.exec(String(text ?? '').trim());
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === match[0] ? match[0] : null;
}

// Whole days since 1970-01-01 for a YYYY-MM-DD day, and back.
export function dayNumber(day) {
  const [year, month, date] = day.split('-').map(Number);
  return Math.round(Date.UTC(year, month - 1, date) / dayMs);
}

export function dayFromNumber(number) {
  return new Date(number * dayMs).toISOString().slice(0, 10);
}

// The viewer's own calendar day, the latest day the time machine date field offers.
export function localDay(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function clampDay(day, start, end) {
  return day < start ? start : day > end ? end : day;
}

// Where a day sits on the track, from 0 at the start to 1 at the end. Days outside the range sit at an end.
export function dayToFraction(day, start, end) {
  const span = dayNumber(end) - dayNumber(start);
  if (span <= 0) return 1;
  return Math.min(1, Math.max(0, (dayNumber(day) - dayNumber(start)) / span));
}

// The day nearest a position on the track.
export function fractionToDay(fraction, start, end) {
  const span = dayNumber(end) - dayNumber(start);
  const clamped = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
  return dayFromNumber(dayNumber(start) + Math.round(clamped * Math.max(0, span)));
}

// Moves a day by whole calendar months, keeping the day of the month where the target month has it
// and otherwise using its last day, so January 31 plus one month is February 28 or 29.
export function addMonths(day, months) {
  const [year, month, date] = day.split('-').map(Number);
  const index = year * 12 + (month - 1) + months;
  const targetYear = Math.floor(index / 12);
  const targetMonth = index - targetYear * 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, targetMonth, Math.min(date, lastDay))).toISOString().slice(0, 10);
}

// The day a slider key moves to, kept within the track, or null for keys the slider does not handle.
// Arrow keys move one day, Page Up and Page Down one month, and Home and End go to the ends.
export function keyStep(key, day, start, end) {
  const from = clampDay(day, start, end);
  const steps = {
    ArrowLeft: () => dayFromNumber(dayNumber(from) - 1),
    ArrowDown: () => dayFromNumber(dayNumber(from) - 1),
    ArrowRight: () => dayFromNumber(dayNumber(from) + 1),
    ArrowUp: () => dayFromNumber(dayNumber(from) + 1),
    PageUp: () => addMonths(from, 1),
    PageDown: () => addMonths(from, -1),
    Home: () => start,
    End: () => end
  };
  return Object.hasOwn(steps, key) ? clampDay(steps[key](), start, end) : null;
}

// A tick at each January 1 inside the range. Labels are kept at least minGap pixels apart by labeling
// every year, every second, fifth or tenth year, whichever is the first to fit the track width.
export function yearTicks(start, end, { width = 0, minGap = 38 } = {}) {
  const first = Number(start.slice(0, 4)) + (start.slice(5) === '01-01' ? 0 : 1);
  const last = Number(end.slice(0, 4));
  const span = dayNumber(end) - dayNumber(start);
  const yearWidth = span > 0 ? width * 365.25 / span : 0;
  const every = [1, 2, 5, 10].find(step => yearWidth * step >= minGap) ?? 10;
  const ticks = [];
  for (let year = first; year <= last; year++) {
    const day = `${String(year).padStart(4, '0')}-01-01`;
    ticks.push({ day, year, fraction: dayToFraction(day, start, end), label: year % every === 0 });
  }
  return ticks;
}

// One tick for each Wayback release day inside the range, oldest first. Releases from wayback.js
// carry their publication day as `day`; two releases on one day make one tick.
export function releaseTicks(releases, start, end) {
  const days = new Map();
  for (const item of releases ?? []) {
    const day = readDay(item?.day);
    if (!day || day < start || day > end || days.has(day)) continue;
    days.set(day, { day, release: item.release, fraction: dayToFraction(day, start, end) });
  }
  return [...days.values()].sort((left, right) => left.day.localeCompare(right.day));
}

// The tick day closest to a day when it is within toleranceDays, so a click near a release mark lands
// on that release; otherwise the day itself. Ties go to the earlier tick.
export function snapDay(day, tickDays, toleranceDays) {
  let best = null;
  let bestDistance = Infinity;
  const target = dayNumber(day);
  for (const candidate of tickDays ?? []) {
    const distance = Math.abs(dayNumber(candidate) - target);
    if (distance < bestDistance || (distance === bestDistance && candidate < best)) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best != null && bestDistance <= toleranceDays ? best : day;
}

// How many days a number of pixels covers on a track of a given width.
export function pixelsToDays(pixels, width, start, end) {
  const span = dayNumber(end) - dayNumber(start);
  return width > 0 ? pixels * span / width : 0;
}

// The screen reader text for the slider: the time machine mode and its day, or today's map.
export function timelineValueText(mode, day, formatDay = value => value) {
  if (mode === 'now' || !day) return 'Now, today’s map';
  return mode === 'since' ? `Changes since ${formatDay(day)}` : `As of ${formatDay(day)}`;
}

// Below these map sizes the timeline starts hidden unless the viewer chose otherwise: a narrower map
// (every phone) leaves the track too short to aim at a day and needs the room for the map buttons, and a
// shorter map would be mostly covered by the bar and the overlays it lifts.
export const timelineMinOpenWidth = 560;
export const timelineMinOpenHeight = 300;

// Whether the timeline starts open. A saved 'open' or 'closed' choice always wins; otherwise it opens
// when the map is at least the minimum size. An unmeasured map (zero or missing size) opens, as before.
export function timelineStartsOpen(stored, { width, height } = {}) {
  if (stored === 'open') return true;
  if (stored === 'closed') return false;
  const measured = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
  return !measured || (width >= timelineMinOpenWidth && height >= timelineMinOpenHeight);
}
