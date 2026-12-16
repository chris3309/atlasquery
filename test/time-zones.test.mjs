import assert from 'node:assert/strict';
import { test } from 'node:test';

// The date picker's latest day and a photo's capture day are the viewer's own calendar day. East of UTC,
// that day starts hours before it does in UTC, so the time machine must accept it too.
process.env.TZ = 'Asia/Tokyo';
const { historyTimestamp } = await import('../public/time-machine.js');
const { metadataFromTags } = await import('../public/photo-metadata.js');

// 08:30 on December 17 in Tokyo, while it is still December 16 in UTC.
const tokyoMorning = new Date('2026-12-16T23:30:00Z');

test('accepts today in the viewer\'s own time zone while UTC is still on the day before', () => {
  assert.equal(tokyoMorning.getDate(), 17, 'the test runs in Tokyo time');
  assert.equal(historyTimestamp('2026-12-17', tokyoMorning), '2026-12-17T00:00:00Z');
  assert.equal(historyTimestamp('2026-12-16', tokyoMorning), '2026-12-16T00:00:00Z');
});

test('still refuses a day the viewer has not reached', () => {
  assert.throws(() => historyTimestamp('2026-12-18', tokyoMorning), /in the past/);
});

test('a photo taken this morning sets a time machine date that can run', () => {
  const { taken } = metadataFromTags({ DateTimeOriginal: '2026:12:17 07:45:00', OffsetTimeOriginal: '+09:00' }, '2026-12-17');
  assert.equal(taken.day, '2026-12-17');
  assert.equal(historyTimestamp(taken.day, tokyoMorning), '2026-12-17T00:00:00Z');
});

// A camera's clock shows its own local day, which can already be tomorrow for the viewer: 08:30 on
// December 17 in Auckland (UTC+13) is 19:30 UTC on December 16, the afternoon of the 16th in Missouri.
test('keeps the capture time of a photo taken where the day is already later than the viewer\'s', () => {
  const { taken } = metadataFromTags({ DateTimeOriginal: '2026:12:17 08:30:00', OffsetTimeOriginal: '+13:00' }, '2026-12-16');
  assert.deepEqual(taken, { day: '2026-12-17', time: '08:30', offset: '+13:00', inHistory: true });
  assert.equal(metadataFromTags({ DateTimeOriginal: '2026:12:18 08:30:00' }, '2026-12-16').taken, null, 'no place on Earth has reached this day');
});
