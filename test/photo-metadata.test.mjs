import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeLocation, describeTaken, hasMetadata, metadataFromTags, noMetadata, readPhotoMetadata, readsMetadata } from '../public/photo-metadata.js';
import { isPhotoFile, preparePhoto, unreadableNote } from '../public/photo-input.js';
import { formatDay } from '../public/time-machine.js';

// A minimal JPEG whose only content is an Exif APP1 segment, built byte by byte so no binary fixture is needed.
function exifJpeg({ latitude, longitude, taken, created, offset, digitizedOffset, modifyOffset, accuracy, refs = true, lowerRefs = false } = {}) {
  const u16 = value => [value & 255, value >> 8 & 255];
  const u32 = value => [value & 255, value >> 8 & 255, value >> 16 & 255, value >>> 24 & 255];
  const ascii = text => ({ type: 2, bytes: [...new TextEncoder().encode(text), 0] });
  const rationals = pairs => ({ type: 5, bytes: pairs.flatMap(([n, d]) => [...u32(n), ...u32(d)]) });
  const dms = value => {
    const abs = Math.abs(value);
    const degrees = Math.floor(abs);
    const minutes = Math.floor((abs - degrees) * 60);
    return [[degrees, 1], [minutes, 1], [Math.round(((abs - degrees) * 60 - minutes) * 600000), 10000]];
  };
  const exif = [];
  if (taken) exif.push([0x9003, ascii(taken)]);
  if (created) exif.push([0x9004, ascii(created)]);
  if (modifyOffset) exif.push([0x9010, ascii(modifyOffset)]);
  if (offset) exif.push([0x9011, ascii(offset)]);
  if (digitizedOffset) exif.push([0x9012, ascii(digitizedOffset)]);
  const gps = [];
  const ref = letter => ascii(lowerRefs ? letter.toLowerCase() : letter);
  if (latitude != null) {
    if (refs) gps.push([1, ref(latitude < 0 ? 'S' : 'N')]);
    gps.push([2, rationals(dms(latitude))]);
  }
  if (longitude != null) {
    if (refs) gps.push([3, ref(longitude < 0 ? 'W' : 'E')]);
    gps.push([4, rationals(dms(longitude))]);
  }
  if (accuracy != null) gps.push([31, rationals([[Math.round(accuracy * 100), 100]])]);
  const ifds = [[], exif, gps];
  if (exif.length) ifds[0].push([0x8769, 1]);
  if (gps.length) ifds[0].push([0x8825, 2]);
  const sizes = ifds.map(entries => 2 + entries.length * 12 + 4);
  const starts = [8, 8 + sizes[0], 8 + sizes[0] + sizes[1]];
  let dataOffset = starts[2] + sizes[2];
  const tiff = [0x49, 0x49, 42, 0, ...u32(8)];
  const data = [];
  for (const entries of ifds) {
    tiff.push(...u16(entries.length));
    for (const [tag, value] of entries.sort((a, b) => a[0] - b[0])) {
      if (typeof value === 'number') {
        tiff.push(...u16(tag), ...u16(4), ...u32(1), ...u32(starts[value]));
        continue;
      }
      tiff.push(...u16(tag), ...u16(value.type), ...u32(value.type === 5 ? value.bytes.length / 8 : value.bytes.length));
      if (value.bytes.length <= 4) {
        tiff.push(...value.bytes, ...Array(4 - value.bytes.length).fill(0));
      } else {
        tiff.push(...u32(dataOffset));
        data.push(...value.bytes);
        dataOffset += value.bytes.length;
      }
    }
    tiff.push(...u32(0));
  }
  const payload = [...new TextEncoder().encode('Exif'), 0, 0, ...tiff, ...data];
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 255, ...payload, 0xff, 0xd9]);
}

const today = '2026-12-15';

test('reads GPS position, accuracy and capture time from a JPEG without sending it anywhere', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('metadata reading must not use the network'));
  const metadata = await readPhotoMetadata(exifJpeg({
    latitude: 38.6247, longitude: -90.1848, accuracy: 4.5, taken: '2021:06:14 15:30:05', offset: '-05:00'
  }), today);
  assert.deepEqual(metadata, {
    location: { latitude: 38.6247, longitude: -90.1848, accuracy: 4.5 },
    taken: { day: '2021-06-14', time: '15:30', offset: '-05:00', inHistory: true }
  });
  assert.equal(describeLocation(metadata.location), '38.62470, -90.18480 · within about 5 m');
  assert.match(describeTaken(metadata.taken, formatDay), /2021 at 15:30 \(UTC-05:00\)$/);
});

test('reads southern and eastern positions and photos with only one of the two', async () => {
  const sydney = await readPhotoMetadata(exifJpeg({ latitude: -33.8568, longitude: 151.2153 }), today);
  assert.deepEqual(sydney, { location: { latitude: -33.8568, longitude: 151.2153, accuracy: null }, taken: null });
  assert.equal(describeLocation(sydney.location), '-33.85680, 151.21530');
  const dated = await readPhotoMetadata(exifJpeg({ created: '2019:01:02 03:04:05' }), today);
  assert.deepEqual(dated, { location: null, taken: { day: '2019-01-02', time: '03:04', offset: null, inHistory: true } });
  assert.match(describeTaken(dated.taken, formatDay), /2019 at 03:04$/);
});

test('photos without metadata or in other formats give empty metadata instead of an error', async () => {
  assert.deepEqual(await readPhotoMetadata(exifJpeg(), today), noMetadata);
  assert.deepEqual(await readPhotoMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), today), noMetadata);
  assert.deepEqual(await readPhotoMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]), today), noMetadata);
  assert.deepEqual(await readPhotoMetadata(new Uint8Array([1, 2, 3]), today), noMetadata);
  assert.equal(hasMetadata(noMetadata), false);
  assert.equal(hasMetadata(null), false);
});

const gpsTags = (latitude, longitude, latitudeRef = 'N', longitudeRef = 'E') =>
  ({ GPSLatitude: latitude, GPSLatitudeRef: latitudeRef, GPSLongitude: longitude, GPSLongitudeRef: longitudeRef });

test('drops GPS and dates that cannot be trusted', () => {
  assert.equal(metadataFromTags(gpsTags([0, 0, 0], [0, 0, 0]), today).location, null);
  assert.equal(metadataFromTags(gpsTags([91, 0, 0], [10, 0, 0]), today).location, null);
  assert.equal(metadataFromTags(gpsTags([Number.NaN, 0, 0], [10, 0, 0]), today).location, null);
  assert.equal(metadataFromTags(gpsTags([-10, 0, 0], [10, 0, 0]), today).location, null);
  assert.equal(metadataFromTags(gpsTags([], [10, 0, 0]), today).location, null);
  assert.equal(metadataFromTags({ GPSLatitude: [10, 0, 0], GPSLatitudeRef: 'N' }, today).location, null);
  assert.equal(metadataFromTags({ latitude: 38.6, longitude: -90.2 }, today).location, null, 'only the GPS tags and their letters count');
  assert.equal(metadataFromTags({ DateTimeOriginal: '2027:01:01 00:00:00' }, today).taken, null);
  assert.equal(metadataFromTags({ DateTimeOriginal: '2021:02:30 10:00:00' }, today).taken, null);
  assert.equal(metadataFromTags({ DateTimeOriginal: '0000:00:00 00:00:00' }, today).taken, null);
  assert.equal(metadataFromTags({ DateTimeOriginal: '1980:01:01 00:00:00' }, today).taken, null);
  assert.equal(metadataFromTags({ DateTimeOriginal: '2021:06:14 10:00:00', OffsetTimeOriginal: 'bogus' }, today).taken.offset, null);
  assert.deepEqual(metadataFromTags(undefined, today), noMetadata);
});

test('falls back to the creation date and marks dates before OpenStreetMap history', () => {
  const broken = metadataFromTags({ DateTimeOriginal: '    :  :     :  :  ', CreateDate: '2011:05:01 12:00:00' }, today);
  assert.deepEqual(broken.taken, { day: '2011-05-01', time: '12:00', offset: null, inHistory: false });
  assert.equal(metadataFromTags({ DateTimeOriginal: '2012:09:13 00:00:00' }, today).taken.inHistory, true);
});

test('HEIC photos count as images even when the browser gives them no type', () => {
  assert.equal(isPhotoFile({ type: '', name: 'IMG_0042.HEIC' }), true);
  assert.equal(isPhotoFile({ type: 'image/heif', name: 'photo' }), true);
  assert.equal(isPhotoFile({ type: 'image/jpeg', name: 'a.jpg' }), true);
  assert.equal(isPhotoFile({ type: 'application/pdf', name: 'notes.pdf' }), false);
  assert.equal(isPhotoFile(undefined), false);
});

test('a GPS position without its N/S or E/W letter is dropped rather than put in the wrong hemisphere', async () => {
  // Without the letters, St. Louis would read as 38.62° N, 90.18° E, in western China.
  assert.deepEqual(await readPhotoMetadata(exifJpeg({ latitude: 38.6247, longitude: -90.1848, refs: false }), today), noMetadata);
  assert.equal(metadataFromTags(gpsTags([38, 37, 28.92], [90, 11, 5.28], 'N', ''), today).location, null);
  assert.equal(metadataFromTags(gpsTags([38, 37, 28.92], [90, 11, 5.28], 'X', 'W'), today).location, null);
  assert.equal(metadataFromTags(gpsTags([38, 37, 28.92], [90, 11, 5.28], 'E', 'N'), today).location, null);
});

test('lowercase and padded GPS letters keep their hemisphere', async () => {
  const santiago = await readPhotoMetadata(exifJpeg({ latitude: -33.4489, longitude: -70.6693, lowerRefs: true }), today);
  assert.deepEqual(santiago.location, { latitude: -33.4489, longitude: -70.6693, accuracy: null });
  assert.deepEqual(metadataFromTags(gpsTags([51, 30, 0], [0, 7, 30], ' n ', 'w '), today).location,
    { latitude: 51.5, longitude: -0.125, accuracy: null });
  assert.deepEqual(metadataFromTags(gpsTags(35.5, 139.25, 'N', 'E'), today).location,
    { latitude: 35.5, longitude: 139.25, accuracy: null }, 'a single decimal value counts as degrees');
});

test('each capture date takes its own UTC offset', async () => {
  const digitized = await readPhotoMetadata(exifJpeg({ created: '2019:01:02 03:04:05', digitizedOffset: '+09:00', offset: '-05:00' }), today);
  assert.equal(digitized.taken.offset, '+09:00', 'the creation date pairs with OffsetTimeDigitized, not OffsetTimeOriginal');
  const original = await readPhotoMetadata(exifJpeg({ taken: '2021:06:14 15:30:05', offset: '-05:00', digitizedOffset: '+09:00' }), today);
  assert.equal(original.taken.offset, '-05:00');
  const modify = await readPhotoMetadata(exifJpeg({ taken: '2021:06:14 15:30:05', modifyOffset: '+01:00' }), today);
  assert.equal(modify.taken.offset, '+01:00', 'OffsetTime fills in when the date has no offset of its own');
  const own = metadataFromTags({ DateTimeOriginal: '2021:06:14 15:30:05', OffsetTimeOriginal: '-05:00', OffsetTime: '+01:00' }, today);
  assert.equal(own.taken.offset, '-05:00');
  assert.equal(metadataFromTags({ CreateDate: '2019:01:02 03:04:05', OffsetTimeOriginal: '-05:00' }, today).taken.offset, null);
});

test('metadata is read only from JPEG and HEIC files', () => {
  assert.equal(readsMetadata({ type: 'image/jpeg', name: 'a.jpg' }), true);
  assert.equal(readsMetadata({ type: 'image/heic', name: 'IMG_0042.HEIC' }), true);
  assert.equal(readsMetadata({ type: '', name: 'IMG_0042.HEIC' }), true);
  assert.equal(readsMetadata({ type: '', name: 'photo.JPEG' }), true);
  assert.equal(readsMetadata({ type: 'image/png', name: 'Pasted image' }), false);
  assert.equal(readsMetadata({ type: 'image/webp', name: 'shot.webp' }), false);
  assert.equal(readsMetadata({ type: 'image/png', name: 'renamed.jpg' }), false, 'the type wins over the name');
  assert.equal(readsMetadata(undefined), false);
});

test('a photo kept only for its metadata says why it cannot be analyzed', async () => {
  const big = { type: 'image/jpeg', name: 'big.jpg', size: 41 * 1024 * 1024 };
  await assert.rejects(preparePhoto(big), error => error.reason === 'size' && /under 40 MB/.test(error.message));
  assert.match(unreadableNote({ unreadable: 'size' }), /over 40 MB/);
  assert.match(unreadableNote({ unreadable: 'format' }), /can’t open the image/);
  assert.doesNotMatch(unreadableNote({ unreadable: 'size' }), /Save it as JPEG/);
});
