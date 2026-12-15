import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeLocation, describeTaken, hasMetadata, metadataFromTags, noMetadata, readPhotoMetadata } from '../public/photo-metadata.js';
import { isPhotoFile } from '../public/photo-input.js';
import { formatDay } from '../public/time-machine.js';

// A minimal JPEG whose only content is an Exif APP1 segment, built byte by byte so no binary fixture is needed.
function exifJpeg({ latitude, longitude, taken, created, offset, accuracy } = {}) {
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
  if (offset) exif.push([0x9011, ascii(offset)]);
  const gps = [];
  if (latitude != null) gps.push([1, ascii(latitude < 0 ? 'S' : 'N')], [2, rationals(dms(latitude))]);
  if (longitude != null) gps.push([3, ascii(longitude < 0 ? 'W' : 'E')], [4, rationals(dms(longitude))]);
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

test('drops GPS and dates that cannot be trusted', () => {
  assert.equal(metadataFromTags({ latitude: 0, longitude: 0 }, today).location, null);
  assert.equal(metadataFromTags({ latitude: 91, longitude: 10 }, today).location, null);
  assert.equal(metadataFromTags({ latitude: Number.NaN, longitude: 10 }, today).location, null);
  assert.equal(metadataFromTags({ latitude: 10 }, today).location, null);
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
