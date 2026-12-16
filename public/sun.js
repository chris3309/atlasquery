// Sun position and shadows for chronolocation: where the sun was at a time and place, and when a shadow
// pointed a given way. The solar position follows NOAA's solar calculator (Meeus, Astronomical Algorithms,
// low-accuracy solar coordinates), which is good to about 0.01° between 1800 and 2100. It treats UTC as
// dynamical time and ignores the observer's height above sea level. Pure functions, no DOM.

const rad = Math.PI / 180;
const deg = 180 / Math.PI;
const dayMs = 86400000;
const earthRadius = 6371008.8;
// The sun's centre is 0.833° below a flat horizon at sunrise and sunset: 0.567° of refraction plus its radius.
const horizonZenith = 90.833;

const sin = degrees => Math.sin(degrees * rad);
const cos = degrees => Math.cos(degrees * rad);
const tan = degrees => Math.tan(degrees * rad);
const mod = (value, base) => ((value % base) + base) % base;

// Signed difference a - b in degrees, wrapped into (-180, 180].
export function angleDifference(a, b) {
  const difference = mod(a - b, 360);
  return difference > 180 ? difference - 360 : difference;
}

export function julianDay(time) {
  return time / dayMs + 2440587.5;
}

// The sun's apparent coordinates at a moment, from NOAA's spreadsheet formulas.
export function solarCoordinates(time) {
  const t = (julianDay(time) - 2451545) / 36525;
  const meanLongitude = mod(280.46646 + t * (36000.76983 + t * 0.0003032), 360);
  const meanAnomaly = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const center = sin(meanAnomaly) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    sin(2 * meanAnomaly) * (0.019993 - 0.000101 * t) + sin(3 * meanAnomaly) * 0.000289;
  const trueLongitude = meanLongitude + center;
  const node = 125.04 - 1934.136 * t;
  const apparentLongitude = trueLongitude - 0.00569 - 0.00478 * sin(node);
  const meanObliquity = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliquity = meanObliquity + 0.00256 * cos(node);
  const declination = Math.asin(sin(obliquity) * sin(apparentLongitude)) * deg;
  const rightAscension = mod(Math.atan2(cos(obliquity) * sin(apparentLongitude), cos(apparentLongitude)) * deg, 360);
  const y = tan(obliquity / 2) ** 2;
  // Minutes that sundial time runs ahead of mean solar time.
  const equationOfTime = 4 * deg * (y * sin(2 * meanLongitude) - 2 * eccentricity * sin(meanAnomaly) +
    4 * eccentricity * y * sin(meanAnomaly) * cos(2 * meanLongitude) -
    .5 * y * y * sin(4 * meanLongitude) - 1.25 * eccentricity * eccentricity * sin(2 * meanAnomaly));
  return { apparentLongitude, obliquity, declination, rightAscension, equationOfTime };
}

// NOAA's approximate atmospheric refraction, in degrees, for a geometric elevation in degrees.
export function refraction(elevation) {
  if (elevation > 85) return 0;
  const t = tan(elevation);
  let arcseconds;
  if (elevation > 5) arcseconds = 58.1 / t - .07 / t ** 3 + .000086 / t ** 5;
  else if (elevation > -.575) arcseconds = 1735 + elevation * (-518.2 + elevation * (103.4 + elevation * (-12.79 + elevation * .711)));
  else arcseconds = -20.772 / t;
  return arcseconds / 3600;
}

// Azimuth (degrees clockwise from true north) and elevation (degrees above the horizon, corrected for
// refraction) of the sun's centre at a moment, seen from a latitude and longitude (east positive).
export function sunPosition(time, latitude, longitude) {
  const { declination, equationOfTime } = solarCoordinates(time);
  const utcMinutes = mod(time, dayMs) / 60000;
  const solarTime = mod(utcMinutes + equationOfTime + 4 * longitude, 1440);
  const hourAngle = solarTime / 4 < 0 ? solarTime / 4 + 180 : solarTime / 4 - 180;
  const cosZenith = Math.min(1, Math.max(-1, sin(latitude) * sin(declination) + cos(latitude) * cos(declination) * cos(hourAngle)));
  const zenith = Math.acos(cosZenith) * deg;
  const trueElevation = 90 - zenith;
  // Meeus 13.5 measures from south; adding 180° gives degrees clockwise from north. atan2 stays well defined at the poles and with the sun overhead.
  const azimuth = mod(Math.atan2(
    sin(hourAngle) * cos(declination),
    cos(hourAngle) * sin(latitude) * cos(declination) - sin(declination) * cos(latitude)
  ) * deg + 180, 360);
  return {
    azimuth,
    elevation: trueElevation + refraction(trueElevation),
    trueElevation,
    declination,
    hourAngle,
    equationOfTime
  };
}

const offsetPattern = /^([+-])(\d{1,2}):?(\d{2})$/;
const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const timePattern = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

// "+05:30" → 330 minutes east of UTC. Returns null for anything outside -12:00 to +14:00.
export function parseOffset(text) {
  // Time zone tables often write the minus as U+2212 MINUS SIGN or an en dash, as in UTC−05:00.
  const match = offsetPattern.exec(String(text ?? '').trim().replace(/^UTC/i, '').replace(/^[\u2212\u2013]/, '-'));
  if (!match || Number(match[3]) > 59) return null;
  const minutes = (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]));
  return minutes >= -720 && minutes <= 840 ? minutes : null;
}

export function formatOffset(minutes) {
  const sign = minutes < 0 ? '-' : '+';
  const absolute = Math.abs(minutes);
  return `${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
}

// Midnight at the start of a local calendar day, as a UTC timestamp, for a clock offset from UTC.
export function localDayStart(day, offsetMinutes) {
  const match = datePattern.exec(String(day ?? '').trim());
  if (!match) return null;
  const midnight = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (new Date(midnight).toISOString().slice(0, 10) !== match[0]) return null;
  return midnight - offsetMinutes * 60000;
}

// Minutes after local midnight for "HH:MM" or "HH:MM:SS".
export function parseClock(text) {
  const match = timePattern.exec(String(text ?? '').trim());
  if (!match) return null;
  const [hours, minutes, seconds] = match.slice(1).map(part => Number(part ?? 0));
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  return hours * 60 + minutes + seconds / 60;
}

// "HH:MM" on the clock with this offset, rounded to the nearest minute as the time slider rounds.
// With seconds, "HH:MM:SS" rounded to the nearest second.
export function formatClock(time, offsetMinutes, seconds = false) {
  const unit = seconds ? 1000 : 60000;
  const local = new Date(Math.round((time + offsetMinutes * 60000) / unit) * unit);
  const text = local.toISOString().slice(11, seconds ? 19 : 16);
  return text;
}

export function localDay(time, offsetMinutes) {
  return new Date(time + offsetMinutes * 60000).toISOString().slice(0, 10);
}

// One solar event near a first guess, in minutes after local midnight. Each pass recomputes the sun's
// declination and equation of time at the previous answer, which settles within a second in a few passes.
function solveEvent(dayStart, offsetMinutes, latitude, longitude, guess, event) {
  let minutes = guess;
  for (let pass = 0; pass < 4; pass++) {
    const { declination, equationOfTime } = solarCoordinates(dayStart + minutes * 60000);
    const noon = mod(720 - 4 * longitude - equationOfTime + offsetMinutes, 1440);
    if (event === 'noon') {
      minutes = noon;
      continue;
    }
    const cosHourAngle = cos(horizonZenith) / (cos(latitude) * cos(declination)) - tan(latitude) * tan(declination);
    if (cosHourAngle < -1) return { polar: 'day' };
    if (cosHourAngle > 1) return { polar: 'night' };
    const hourAngle = Math.acos(cosHourAngle) * deg;
    minutes = noon + (event === 'sunrise' ? -4 : 4) * hourAngle;
  }
  return { minutes };
}

// Sunrise, solar noon and sunset for a local calendar day, as UTC timestamps. On a day with no sunrise or
// sunset, polar is 'day' (the sun stays up) or 'night' (it stays down) and both are null. An event can fall
// just outside the calendar day where the clock offset is far from local solar time.
export function sunTimes(day, offsetMinutes, latitude, longitude) {
  const dayStart = localDayStart(day, offsetMinutes);
  if (dayStart == null) return null;
  const noon = solveEvent(dayStart, offsetMinutes, latitude, longitude, 720, 'noon').minutes;
  const at = minutes => dayStart + minutes * 60000;
  const rise = solveEvent(dayStart, offsetMinutes, latitude, longitude, noon - 360, 'sunrise');
  const set = solveEvent(dayStart, offsetMinutes, latitude, longitude, noon + 360, 'sunset');
  const polar = rise.polar ?? set.polar ?? null;
  return {
    noon: at(noon),
    noonElevation: sunPosition(at(noon), latitude, longitude).elevation,
    sunrise: polar ? null : at(rise.minutes),
    sunset: polar ? null : at(set.minutes),
    polar
  };
}

const compassPoints = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

// The nearest of the 16 compass points to a bearing in degrees.
export function compassPoint(bearing) {
  return compassPoints[Math.round(mod(bearing, 360) / 22.5) % 16];
}

// The direction a vertical object's shadow points, opposite the sun.
export function shadowBearing(azimuth) {
  return mod(azimuth + 180, 360);
}

// Length of the shadow a vertical object of this height casts on level ground, or null with the sun down.
export function shadowLength(height, elevation) {
  if (!(elevation > 0) || !(height >= 0)) return null;
  return height / tan(elevation);
}

// A point a distance in meters away along a bearing, on a sphere.
export function destinationPoint(latitude, longitude, bearing, distance) {
  const angle = distance / earthRadius;
  const lat = Math.asin(sin(latitude) * Math.cos(angle) + cos(latitude) * Math.sin(angle) * cos(bearing));
  const lon = longitude * rad + Math.atan2(sin(bearing) * Math.sin(angle) * cos(latitude), Math.cos(angle) - sin(latitude) * Math.sin(lat));
  return { lat: lat * deg, lon: mod(lon * deg + 540, 360) - 180 };
}

// Finds the times on a local day when a vertical object's shadow points along a measured bearing. Each match
// gives the exact time, the span in which the shadow is within `tolerance` degrees of the bearing, and the
// sun's elevation then. With a height-to-shadow ratio, each match also says whether the sun's elevation fits
// it (atan of the ratio, within `elevationTolerance` degrees).
export function shadowTimes({ day, offsetMinutes, latitude, longitude, bearing, ratio = null, tolerance = 1, elevationTolerance = 2, step = 1 }) {
  const dayStart = localDayStart(day, offsetMinutes);
  if (dayStart == null || !Number.isFinite(bearing)) return [];
  const sample = minutes => {
    const position = sunPosition(dayStart + minutes * 60000, latitude, longitude);
    return { minutes, position, difference: angleDifference(shadowBearing(position.azimuth), bearing), up: position.elevation > 0 };
  };
  const samples = [];
  for (let minutes = 0; minutes <= 1440; minutes += step) samples.push(sample(minutes));

  const exact = [];
  for (let index = 1; index < samples.length; index++) {
    const before = samples[index - 1];
    const after = samples[index];
    if (!before.up && !after.up) continue;
    // A change of side near the bearing, not the jump at the opposite bearing where the difference wraps.
    const crosses = (before.difference < 0) !== (after.difference < 0) &&
      Math.abs(before.difference) < 90 && Math.abs(after.difference) < 90;
    if (crosses) {
      // Bisect to the moment the shadow lines up, to well under a second.
      let low = before;
      let high = after;
      for (let pass = 0; pass < 30 && high.minutes - low.minutes > 1 / 600; pass++) {
        const middle = sample((low.minutes + high.minutes) / 2);
        if ((middle.difference < 0) === (low.difference < 0)) low = middle;
        else high = middle;
      }
      const best = Math.abs(low.difference) <= Math.abs(high.difference) ? low : high;
      if (best.up) exact.push(best);
    }
  }
  // A shadow that turns back just short of the bearing (near the tropics) never crosses it but can still
  // come within the tolerance. Keep the closest minute of any such approach.
  for (let index = 1; index < samples.length - 1; index++) {
    const [before, here, after] = [samples[index - 1], samples[index], samples[index + 1]];
    const closest = Math.abs(here.difference) <= tolerance && here.up &&
      Math.abs(here.difference) < Math.abs(before.difference) && Math.abs(here.difference) <= Math.abs(after.difference) &&
      (before.difference < 0) === (here.difference < 0) && (after.difference < 0) === (here.difference < 0);
    if (closest) exact.push(here);
  }

  const fitElevation = ratio > 0 ? Math.atan(ratio) * deg : null;
  return exact
    .sort((a, b) => a.minutes - b.minutes)
    .filter((match, index, sorted) => index === 0 || match.minutes - sorted[index - 1].minutes > step)
    .map(match => {
      // Walk out a minute at a time while the shadow stays within the tolerance and the sun stays up.
      const within = minutes => {
        const point = sample(minutes);
        return point.up && Math.abs(point.difference) <= tolerance;
      };
      let from = match.minutes;
      let to = match.minutes;
      while (from - step >= -720 && within(from - step)) from -= step;
      while (to + step <= 2160 && within(to + step)) to += step;
      const { azimuth, elevation } = match.position;
      return {
        time: dayStart + match.minutes * 60000,
        from: dayStart + from * 60000,
        to: dayStart + to * 60000,
        azimuth,
        shadowBearing: shadowBearing(azimuth),
        elevation,
        ratio: tan(elevation),
        fits: fitElevation == null ? null : Math.abs(elevation - fitElevation) <= elevationTolerance
      };
    });
}

// The moment the tool opens on: a photo's capture time and UTC offset when it has them, otherwise now
// on this browser's clock. A photo without a recorded offset keeps its clock time with the browser's
// offset for that day, which may be wrong, so `offsetKnown` is false.
export function startingMoment(taken, now = new Date()) {
  const browserOffset = date => 0 - date.getTimezoneOffset();
  if (taken?.day && taken.time) {
    const recorded = parseOffset(taken.offset);
    const [year, month, date] = taken.day.split('-').map(Number);
    const [hours, minutes] = taken.time.split(':').map(Number);
    const offset = recorded ?? browserOffset(new Date(year, month - 1, date, hours, minutes));
    return { day: taken.day, minutes: hours * 60 + minutes, offset, fromPhoto: true, offsetKnown: recorded != null };
  }
  const offset = browserOffset(now);
  const local = now.getTime() + offset * 60000;
  return {
    day: new Date(local).toISOString().slice(0, 10),
    minutes: Math.floor(mod(local, dayMs) / 60000),
    offset,
    fromPhoto: false,
    offsetKnown: true
  };
}
