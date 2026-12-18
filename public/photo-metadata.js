import { parse } from './vendor/exifr-lite.js';
import { firstHistoryDate } from './time-machine.js';

// Reads only the tags Atlas Query uses. The file never leaves the browser for this step.
const readOptions = {
  tiff: false,
  ifd0: false,
  exif: ['DateTimeOriginal', 'CreateDate', 'OffsetTimeOriginal', 'OffsetTimeDigitized', 'OffsetTime'],
  gps: ['GPSLatitude', 'GPSLatitudeRef', 'GPSLongitude', 'GPSLongitudeRef', 'GPSHPositioningError'],
  reviveValues: false,
  mergeOutput: true
};
const exifDate = /^(\d{4}):(\d{2}):(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/;
const offsetPattern = /^[+-]\d{2}:\d{2}$/;

function localToday(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

// The day after a YYYY-MM-DD day. A camera's clock shows its own local day, which can be a day ahead of the
// viewer's where the photo was taken east of them, so that day is still a real capture day.
function nextDay(day) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export const noMetadata = Object.freeze({ location: null, taken: null });

// Degrees, minutes and seconds with their hemisphere letter, as decimal degrees. A coordinate whose letter is
// missing or unknown could be on either side of the equator or the prime meridian, so it gives null, not a guess.
function decimalDegrees(parts, ref, [positive, negative]) {
  const values = Array.isArray(parts) ? parts : [parts];
  if (values.length > 3 || !values.every(value => Number.isFinite(value) && value >= 0)) return null;
  const letter = typeof ref === 'string' ? ref.trim().toUpperCase() : '';
  if (letter !== positive && letter !== negative) return null;
  const [degrees, minutes = 0, seconds = 0] = values;
  const value = degrees + minutes / 60 + seconds / 3600;
  return letter === negative ? -value : value;
}

function readLocation(tags) {
  const latitude = decimalDegrees(tags.GPSLatitude, tags.GPSLatitudeRef, 'NS');
  const longitude = decimalDegrees(tags.GPSLongitude, tags.GPSLongitudeRef, 'EW');
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  // Cameras without a fix sometimes write 0, 0.
  if (latitude === 0 && longitude === 0) return null;
  const error = tags.GPSHPositioningError;
  return {
    latitude: Math.round(latitude * 1e6) / 1e6,
    longitude: Math.round(longitude * 1e6) / 1e6,
    accuracy: Number.isFinite(error) && error > 0 ? error : null
  };
}

function readOffset(value) {
  return typeof value === 'string' && offsetPattern.test(value.trim()) ? value.trim() : null;
}

// Each date tag has its own UTC offset tag. OffsetTime belongs to the file's modify date, which is
// usually the same moment for an unedited photo, so it serves only when the date's own offset is missing.
const dateTags = [['DateTimeOriginal', 'OffsetTimeOriginal'], ['CreateDate', 'OffsetTimeDigitized']];

// The capture time as the camera's clock showed it, which is local time where the photo was taken.
function readTaken(tags, today) {
  const latest = nextDay(today);
  for (const [key, offsetKey] of dateTags) {
    const match = exifDate.exec(String(tags[key] ?? '').trim());
    if (!match) continue;
    const [, year, month, day, hour, minute, second] = match;
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    if (date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) continue;
    const text = `${year}-${month}-${day}`;
    if (year < '1990' || text > latest) continue;
    const offset = readOffset(tags[offsetKey]) ?? readOffset(tags.OffsetTime);
    return { day: text, time: hour ? `${hour}:${minute}` : null, offset, inHistory: text >= firstHistoryDate };
  }
  return null;
}

// Atlas Query reads metadata from JPEG and HEIC files only, so a PNG or WebP photo's own tags go unread.
// Some systems give HEIC photos no MIME type, so the file name counts when the type is missing.
export function readsMetadata(file) {
  const type = String(file?.type ?? '').toLowerCase();
  if (['image/jpeg', 'image/jpg', 'image/pjpeg', 'image/heic', 'image/heif'].includes(type)) return true;
  return !type && /\.(jpe?g|heic|heif)$/i.test(file?.name ?? '');
}

// Turns raw tags from exifr into a location and capture day Atlas Query can use, dropping values it can't trust.
export function metadataFromTags(tags, today = localToday()) {
  if (!tags || typeof tags !== 'object') return noMetadata;
  return { location: readLocation(tags), taken: readTaken(tags, today) };
}

// Reads GPS position and capture time from a JPEG or HEIC file. Files without metadata, or in formats
// exifr can't read, give empty metadata rather than an error.
export async function readPhotoMetadata(file, today) {
  try {
    return metadataFromTags(await parse(file, readOptions), today);
  } catch {
    return noMetadata;
  }
}

export function hasMetadata(metadata) {
  return Boolean(metadata?.location || metadata?.taken);
}

// "Jun 14, 2021 at 15:30 (UTC-05:00)", with the camera's own clock time.
export function describeTaken(taken, formatDay) {
  if (!taken) return '';
  let text = formatDay(taken.day);
  if (taken.time) text += ` at ${taken.time}`;
  if (taken.time && taken.offset) text += ` (UTC${taken.offset})`;
  return text;
}

export function describeLocation(location) {
  if (!location) return '';
  const accuracy = location.accuracy ? ` · within about ${Math.max(1, Math.round(location.accuracy)).toLocaleString()} m` : '';
  return `${location.latitude.toFixed(5)}, ${location.longitude.toFixed(5)}${accuracy}`;
}
