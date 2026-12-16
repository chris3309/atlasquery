import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addMonths, clampDay, dayFromNumber, dayNumber, dayToFraction, fractionToDay, keyStep, localDay, pixelsToDays,
  readDay, releaseTicks, snapDay, timelineStart, timelineStartsOpen, timelineValueText, yearTicks
} from '../public/timeline.js';

const end = '2026-12-16';

test('starts at the OpenStreetMap history start', () => {
  assert.equal(timelineStart, '2012-09-13');
});

test('reads only real calendar days', () => {
  assert.equal(readDay('2024-02-29'), '2024-02-29');
  assert.equal(readDay(' 2019-03-04 '), '2019-03-04');
  assert.equal(readDay('2023-02-29'), null);
  assert.equal(readDay('2023-3-04'), null);
  assert.equal(readDay(''), null);
  assert.equal(readDay(undefined), null);
});

test('counts whole days across leap years and converts back', () => {
  assert.equal(dayNumber('1970-01-01'), 0);
  assert.equal(dayNumber('2024-03-01') - dayNumber('2024-02-28'), 2);
  assert.equal(dayNumber('2023-03-01') - dayNumber('2023-02-28'), 1);
  assert.equal(dayFromNumber(dayNumber('2016-02-29')), '2016-02-29');
  assert.equal(dayFromNumber(dayNumber(timelineStart) + 1), '2012-09-14');
});

test('formats the viewer’s local day', () => {
  assert.equal(localDay(new Date(2026, 0, 5, 23, 30)), '2026-01-05');
});

test('maps days to track positions and back', () => {
  assert.equal(dayToFraction(timelineStart, timelineStart, end), 0);
  assert.equal(dayToFraction(end, timelineStart, end), 1);
  assert.equal(dayToFraction('2000-01-01', timelineStart, end), 0);
  assert.equal(dayToFraction('2030-01-01', timelineStart, end), 1);
  assert.equal(dayToFraction('2020-01-02', '2020-01-01', '2020-01-03'), 0.5);
  assert.equal(dayToFraction('2020-01-01', '2020-01-01', '2020-01-01'), 1);
  assert.equal(fractionToDay(0, timelineStart, end), timelineStart);
  assert.equal(fractionToDay(1, timelineStart, end), end);
  assert.equal(fractionToDay(-0.4, timelineStart, end), timelineStart);
  assert.equal(fractionToDay(1.7, timelineStart, end), end);
  assert.equal(fractionToDay(Number.NaN, timelineStart, end), timelineStart);
  assert.equal(fractionToDay(0.5, '2020-01-01', '2020-01-03'), '2020-01-02');
  assert.equal(fractionToDay(0.74, '2020-01-01', '2020-01-03'), '2020-01-02');
  assert.equal(fractionToDay(0.76, '2020-01-01', '2020-01-03'), '2020-01-03');
  for (const day of ['2012-09-13', '2014-02-20', '2016-02-29', '2019-03-04', '2026-12-16']) {
    assert.equal(fractionToDay(dayToFraction(day, timelineStart, end), timelineStart, end), day);
  }
});

test('clamps days to the track', () => {
  assert.equal(clampDay('2010-01-01', timelineStart, end), timelineStart);
  assert.equal(clampDay('2027-01-01', timelineStart, end), end);
  assert.equal(clampDay('2018-06-30', timelineStart, end), '2018-06-30');
});

test('adds calendar months and keeps the day where the month has it', () => {
  assert.equal(addMonths('2019-03-04', 1), '2019-04-04');
  assert.equal(addMonths('2019-03-04', -1), '2019-02-04');
  assert.equal(addMonths('2019-01-31', 1), '2019-02-28');
  assert.equal(addMonths('2020-01-31', 1), '2020-02-29');
  assert.equal(addMonths('2019-12-15', 1), '2020-01-15');
  assert.equal(addMonths('2019-01-15', -1), '2018-12-15');
  assert.equal(addMonths('2019-03-31', -1), '2019-02-28');
});

test('moves by a day with arrows, a month with Page keys, and to the ends with Home and End', () => {
  assert.equal(keyStep('ArrowLeft', '2019-03-01', timelineStart, end), '2019-02-28');
  assert.equal(keyStep('ArrowDown', '2019-03-01', timelineStart, end), '2019-02-28');
  assert.equal(keyStep('ArrowRight', '2019-02-28', timelineStart, end), '2019-03-01');
  assert.equal(keyStep('ArrowUp', '2019-12-31', timelineStart, end), '2020-01-01');
  assert.equal(keyStep('PageUp', '2019-01-31', timelineStart, end), '2019-02-28');
  assert.equal(keyStep('PageDown', '2019-03-31', timelineStart, end), '2019-02-28');
  assert.equal(keyStep('Home', '2019-03-31', timelineStart, end), timelineStart);
  assert.equal(keyStep('End', '2019-03-31', timelineStart, end), end);
  assert.equal(keyStep('Enter', '2019-03-31', timelineStart, end), null);
  assert.equal(keyStep('a', '2019-03-31', timelineStart, end), null);
});

test('keeps key steps within the track', () => {
  assert.equal(keyStep('ArrowLeft', timelineStart, timelineStart, end), timelineStart);
  assert.equal(keyStep('PageDown', '2012-10-01', timelineStart, end), timelineStart);
  assert.equal(keyStep('ArrowRight', end, timelineStart, end), end);
  assert.equal(keyStep('PageUp', '2026-11-30', timelineStart, end), end);
  assert.equal(keyStep('ArrowRight', '2030-05-05', timelineStart, end), end);
});

test('puts a tick at each January 1 and thins labels to fit the width', () => {
  const wide = yearTicks(timelineStart, end, { width: 1400 });
  assert.deepEqual(wide.map(tick => tick.year), [2013, 2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]);
  assert.ok(wide.every(tick => tick.label));
  assert.equal(wide[0].day, '2013-01-01');
  assert.ok(wide[0].fraction > 0 && wide[0].fraction < 0.05);
  assert.ok(wide.every((tick, index) => index === 0 || tick.fraction > wide[index - 1].fraction));
  const narrow = yearTicks(timelineStart, end, { width: 300 });
  assert.equal(narrow.length, 14);
  assert.deepEqual(narrow.filter(tick => tick.label).map(tick => tick.year), [2014, 2016, 2018, 2020, 2022, 2024, 2026]);
  const tiny = yearTicks(timelineStart, end, { width: 120 });
  assert.deepEqual(tiny.filter(tick => tick.label).map(tick => tick.year), [2015, 2020, 2025]);
  assert.deepEqual(yearTicks('2020-01-01', '2021-06-01', { width: 500 }).map(tick => [tick.day, tick.fraction]), [['2020-01-01', 0], ['2021-01-01', 366 / 517]]);
});

test('makes one release tick per day inside the range, oldest first', () => {
  const releases = [
    { release: 3, day: '2027-01-01' },
    { release: 9, day: '2024-05-02' },
    { release: 8, day: '2024-05-02' },
    { release: 2, day: '2014-02-20' },
    { release: 1, day: 'not a day' },
    { release: 0, day: '2011-01-01' }
  ];
  const ticks = releaseTicks(releases, timelineStart, end);
  assert.deepEqual(ticks.map(tick => [tick.day, tick.release]), [['2014-02-20', 2], ['2024-05-02', 9]]);
  assert.equal(ticks[0].fraction, dayToFraction('2014-02-20', timelineStart, end));
  assert.deepEqual(releaseTicks(null, timelineStart, end), []);
});

test('snaps a click to a nearby release day', () => {
  const days = ['2019-02-20', '2019-03-14', '2019-04-01'];
  assert.equal(snapDay('2019-03-10', days, 5), '2019-03-14');
  assert.equal(snapDay('2019-03-25', days, 5), '2019-03-25');
  assert.equal(snapDay('2019-03-25', days, 7), '2019-04-01');
  assert.equal(snapDay('2019-03-14', days, 0), '2019-03-14');
  assert.equal(snapDay('2019-03-10', [], 30), '2019-03-10');
  // Equally close: the earlier release wins.
  assert.equal(snapDay('2019-03-23', ['2019-04-01', '2019-03-14'], 20), '2019-03-14');
});

test('converts pixels to days on the track', () => {
  assert.equal(pixelsToDays(10, 100, '2020-01-01', '2020-04-10'), 10);
  assert.equal(pixelsToDays(7, 0, timelineStart, end), 0);
});

test('describes the slider value for screen readers', () => {
  const format = day => `on ${day}`;
  assert.equal(timelineValueText('now', '2019-03-04', format), 'Now, today’s map');
  assert.equal(timelineValueText('asof', null, format), 'Now, today’s map');
  assert.equal(timelineValueText('asof', '2019-03-04', format), 'As of on 2019-03-04');
  assert.equal(timelineValueText('since', '2019-03-04', format), 'Changes since on 2019-03-04');
});

test('starts open only on a map big enough for it, unless the viewer chose', () => {
  // Desktop maps, including a short 768p laptop window (map about 390 px tall).
  assert.equal(timelineStartsOpen(null, { width: 1100, height: 700 }), true);
  assert.equal(timelineStartsOpen(null, { width: 900, height: 390 }), true);
  assert.equal(timelineStartsOpen(null, { width: 560, height: 300 }), true);
  // Phones (map full width, 410 px tall) and narrow or very short desktop maps start hidden.
  assert.equal(timelineStartsOpen(null, { width: 390, height: 410 }), false);
  assert.equal(timelineStartsOpen(null, { width: 559, height: 700 }), false);
  assert.equal(timelineStartsOpen(null, { width: 1100, height: 299 }), false);
  // A saved choice always wins.
  assert.equal(timelineStartsOpen('open', { width: 390, height: 410 }), true);
  assert.equal(timelineStartsOpen('closed', { width: 1100, height: 700 }), false);
  // Unknown stored values are ignored; an unmeasured map opens as before.
  assert.equal(timelineStartsOpen('junk', { width: 390, height: 410 }), false);
  assert.equal(timelineStartsOpen(null, { width: 0, height: 0 }), true);
  assert.equal(timelineStartsOpen(null), true);
});
