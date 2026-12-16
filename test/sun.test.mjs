import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  angleDifference, compassPoint, destinationPoint, formatClock, formatOffset, julianDay, localDay, localDayStart,
  parseClock, parseOffset, refraction, shadowBearing, shadowLength, shadowTimes, solarCoordinates, startingMoment,
  sunPosition, sunTimes
} from '../public/sun.js';

const near = (actual, expected, tolerance, label) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: expected ${expected} ± ${tolerance}, got ${actual}`);
// Seconds after local midnight for a timestamp on a clock with this offset.
const clockSeconds = (time, offset) => {
  const [hours, minutes, seconds] = formatClock(time, offset, true).split(':').map(Number);
  return hours * 3600 + minutes * 60 + seconds;
};
const seconds = text => text.split(':').map(Number).reduce((total, part) => total * 60 + part, 0);

test('Julian day matches the J2000 epoch', () => {
  assert.equal(julianDay(Date.UTC(2000, 0, 1, 12)), 2451545);
});

// Meeus, Astronomical Algorithms (2nd ed.), example 25.a and 28.b: 1992 October 13.0, which the NOAA
// calculator's formulas come from.
test('solar coordinates reproduce Meeus examples 25.a and 28.b', () => {
  const sun = solarCoordinates(Date.UTC(1992, 9, 13));
  near(sun.apparentLongitude, 199.90895, .00005, 'apparent longitude');
  near(sun.rightAscension, 198.38083, .00005, 'right ascension');
  near(sun.declination, -7.78507, .00005, 'declination');
  near(sun.obliquity, 23.43999, .00005, 'obliquity');
  // 13 min 42.6 s
  near(sun.equationOfTime, 13.71, .005, 'equation of time');
});

// NREL Solar Position Algorithm report (Reda and Andreas, 2003), table A4.1: Golden, Colorado,
// 2003-10-17 12:30:30 at UTC-07:00. Its zenith is topocentric for 820 mbar and 11 °C, so allow a few
// thousandths of a degree for parallax and the pressure in the refraction.
test('sun position matches the NREL SPA reference case', () => {
  const latitude = 39.742476;
  const longitude = -105.1786;
  const position = sunPosition(Date.UTC(2003, 9, 17, 19, 30, 30), latitude, longitude);
  near(90 - position.elevation, 50.11162, .01, 'zenith');
  near(position.azimuth, 194.34024, .01, 'azimuth');
  const times = sunTimes('2003-10-17', -420, latitude, longitude);
  near(clockSeconds(times.sunrise, -420), seconds('06:12:43'), 30, 'sunrise');
  near(clockSeconds(times.noon, -420), seconds('11:46:04'), 30, 'solar noon');
  // Sunset is when the sun's centre is 0.833° below a level horizon.
  near(sunPosition(times.sunset, latitude, longitude).trueElevation, -.833, .01, 'sunset elevation');
});

test('solar noon at Greenwich on the March 2024 equinox', () => {
  const times = sunTimes('2024-03-20', 0, 51.4769, 0);
  // The equation of time is about -7.3 minutes, so the sun crosses the meridian at about 12:07 UTC.
  assert.equal(formatClock(times.noon, 0), '12:07');
  // Latitude complement, plus a small northern declination and refraction.
  near(times.noonElevation, 38.69, .05, 'noon elevation');
  near(sunPosition(times.noon, 51.4769, 0).azimuth, 180, .05, 'noon azimuth');
  // The published 06:02 and 18:14 for central London, 0.13° further west, to the nearest minute.
  assert.equal(formatClock(times.sunrise, 0), '06:02');
  assert.equal(formatClock(times.sunset, 0), '18:14');
});

test('solar noon in St. Louis on the September 2024 equinox, on daylight time', () => {
  const times = sunTimes('2024-09-22', -300, 38.627, -90.199);
  // Mean noon at 90.2° W is 18:00:48 UTC, and in late September sundials run about 7.5 minutes fast,
  // so the sun crosses the meridian near 17:53:18 UTC, 12:53:18 on daylight time.
  near(clockSeconds(times.noon, -300), seconds('12:53:18'), 30, 'solar noon');
  near(times.noonElevation, 90 - 38.627, .4, 'noon elevation');
  // Day and night are close to equal, a few minutes longer for refraction and the sun's disk.
  const daylight = (times.sunset - times.sunrise) / 60000;
  assert.ok(daylight > 720 && daylight < 735, `daylight ${daylight} minutes`);
});

test('the sun is in the north at noon in the southern hemisphere', () => {
  const times = sunTimes('2024-06-21', 600, -33.8688, 151.2093);
  const noon = sunPosition(times.noon, -33.8688, 151.2093);
  near(Math.abs(angleDifference(noon.azimuth, 0)), 0, .05, 'noon azimuth');
  near(noon.elevation, 90 - 33.8688 - 23.44, .1, 'noon elevation');
  // Sydney's winter solstice: sunrise about 07:00, sunset about 16:54 (16:53:56 to the second).
  assert.equal(formatClock(times.sunrise, 600), '07:00');
  assert.equal(formatClock(times.sunset, 600), '16:54');
  const morning = sunPosition(times.noon - 3 * 3600000, -33.8688, 151.2093);
  assert.ok(morning.azimuth > 0 && morning.azimuth < 90, `morning sun in the northeast, got ${morning.azimuth}`);
  // So a shadow points roughly south at noon.
  near(Math.abs(angleDifference(shadowBearing(noon.azimuth), 180)), 0, .05, 'noon shadow');
});

test('polar day and polar night have no sunrise or sunset', () => {
  const summer = sunTimes('2024-06-21', 120, 69.6496, 18.956);
  assert.equal(summer.polar, 'day');
  assert.equal(summer.sunrise, null);
  assert.equal(summer.sunset, null);
  assert.ok(summer.noonElevation > 40);
  const winter = sunTimes('2024-12-21', 60, 69.6496, 18.956);
  assert.equal(winter.polar, 'night');
  assert.ok(winter.noonElevation < 0);
  // Midnight sun: still above the horizon at local midnight.
  assert.ok(sunPosition(localDayStart('2024-06-22', 120), 69.6496, 18.956).elevation > 0);
  // South of the Antarctic circle in June, the sun never rises.
  assert.equal(sunTimes('2024-06-21', 0, -75, 0).polar, 'night');
});

test('sun position is defined at the poles and with the sun overhead', () => {
  const pole = sunPosition(Date.UTC(2024, 5, 21, 12), 90, 0);
  assert.ok(Number.isFinite(pole.azimuth));
  near(pole.elevation, 23.44, .05, 'north pole elevation');
  const overhead = sunTimes('2024-06-21', 0, 23.44, 0);
  assert.ok(Number.isFinite(sunPosition(overhead.noon, 23.44, 0).azimuth));
  near(overhead.noonElevation, 90, .05, 'overhead');
});

test('refraction lifts the sun by about half a degree at the horizon', () => {
  near(refraction(0), .482, .005, 'horizon');
  near(refraction(45), .016, .001, '45°');
  assert.equal(refraction(89), 0);
});

test('shadow length and direction', () => {
  near(shadowLength(10, 45), 10, 1e-9, '45°');
  near(shadowLength(10, 30), 17.3205, 1e-4, '30°');
  assert.equal(shadowLength(10, 0), null);
  assert.equal(shadowLength(10, -3), null);
  assert.equal(shadowBearing(90), 270);
  assert.equal(shadowBearing(250), 70);
  assert.equal(compassPoint(0), 'N');
  assert.equal(compassPoint(359), 'N');
  assert.equal(compassPoint(247.5), 'WSW');
  assert.equal(compassPoint(-45), 'NW');
});

test('destination point follows a bearing', () => {
  const east = destinationPoint(0, 0, 90, 111195);
  near(east.lat, 0, 1e-9, 'latitude');
  near(east.lon, 1, 1e-4, 'longitude');
  const north = destinationPoint(38.6, -90.2, 0, 1000);
  near(north.lat - 38.6, 1000 / 111195, 1e-6, 'north');
  near(destinationPoint(0, 179.9, 90, 22239).lon, -179.9, 1e-4, 'across the antimeridian');
});

test('offsets, clock times and local days', () => {
  assert.equal(parseOffset('-05:00'), -300);
  assert.equal(parseOffset('+0530'), 330);
  assert.equal(parseOffset('UTC+14:00'), 840);
  assert.equal(parseOffset('+14:30'), null);
  assert.equal(parseOffset('5'), null);
  assert.equal(formatOffset(-300), '-05:00');
  assert.equal(formatOffset(345), '+05:45');
  assert.equal(formatOffset(0), '+00:00');
  assert.equal(localDayStart('2024-06-21', -300), Date.UTC(2024, 5, 21, 5));
  assert.equal(localDayStart('2024-02-30', 0), null);
  assert.equal(parseClock('15:30'), 930);
  assert.equal(parseClock('24:00'), null);
  assert.equal(formatClock(Date.UTC(2024, 5, 21, 20, 5, 9), -300, true), '15:05:09');
  assert.equal(localDay(Date.UTC(2024, 5, 21, 2), -300), '2024-06-20');
});

test('starts from the photo capture time and offset, otherwise now', () => {
  assert.deepEqual(startingMoment({ day: '2021-06-14', time: '15:30', offset: '-05:00' }), {
    day: '2021-06-14', minutes: 930, offset: -300, fromPhoto: true, offsetKnown: true
  });
  const unknown = startingMoment({ day: '2021-06-14', time: '07:05', offset: null });
  assert.equal(unknown.minutes, 425);
  assert.equal(unknown.offsetKnown, false);
  assert.ok(Number.isInteger(unknown.offset));
  // A capture day without a time falls back to now.
  const now = new Date(Date.UTC(2024, 0, 2, 3, 4));
  const start = startingMoment({ day: '2021-06-14', time: null }, now);
  assert.equal(start.fromPhoto, false);
  assert.equal(localDayStart(start.day, start.offset) + start.minutes * 60000, now.getTime());
});

test('finds the time a shadow points along a measured bearing', () => {
  const day = '2024-06-21';
  const offsetMinutes = -300;
  const latitude = 38.627;
  const longitude = -90.199;
  const time = localDayStart(day, offsetMinutes) + (15 * 60 + 20) * 60000;
  const position = sunPosition(time, latitude, longitude);
  const ratio = Math.tan(position.elevation * Math.PI / 180);
  const found = shadowTimes({ day, offsetMinutes, latitude, longitude, bearing: shadowBearing(position.azimuth), ratio });
  assert.equal(found.length, 1);
  near(found[0].time, time, 1000, 'match time');
  assert.ok(found[0].from < time && found[0].to > time);
  assert.equal(found[0].fits, true);
  near(found[0].ratio, ratio, 1e-6, 'ratio');
  // The span is where the shadow stays within 1° of the bearing.
  for (const edge of [found[0].from, found[0].to]) {
    near(Math.abs(angleDifference(shadowBearing(sunPosition(edge, latitude, longitude).azimuth), shadowBearing(position.azimuth))), 1, .5, 'edge');
  }
  // A ratio for a much higher sun does not fit.
  const steep = shadowTimes({ day, offsetMinutes, latitude, longitude, bearing: shadowBearing(position.azimuth), ratio: 5 });
  assert.equal(steep[0].fits, false);
  // A noon shadow points due north at this latitude, and never due south in June.
  const north = shadowTimes({ day, offsetMinutes, latitude, longitude, bearing: 0 });
  assert.equal(north.length, 1);
  near(north[0].time, sunTimes(day, offsetMinutes, latitude, longitude).noon, 2000, 'noon shadow');
  assert.deepEqual(shadowTimes({ day, offsetMinutes, latitude, longitude, bearing: 180 }), []);
  // Only daylight counts: in June the sun sets in the northwest here and keeps moving north below the
  // horizon, so a shadow toward the south-southeast would need the sun after dark.
  assert.deepEqual(shadowTimes({ day, offsetMinutes, latitude, longitude, bearing: 150 }), []);
});

test('a shadow that turns back near the tropics can match twice or just touch', () => {
  // At 10° N in June the sun stays north of east all morning: its azimuth rises to a maximum and turns back.
  const day = '2024-06-21';
  const dayStart = localDayStart(day, 0);
  let peak = 0;
  for (let minutes = 0; minutes < 720; minutes++) {
    const position = sunPosition(dayStart + minutes * 60000, 10, 0);
    if (position.elevation > 0) peak = Math.max(peak, position.azimuth);
  }
  const options = { day, offsetMinutes: 0, latitude: 10, longitude: 0 };
  assert.equal(shadowTimes({ ...options, bearing: shadowBearing(peak - .5) }).length, 2);
  assert.equal(shadowTimes({ ...options, bearing: shadowBearing(peak + .5) }).length, 1);
  assert.equal(shadowTimes({ ...options, bearing: shadowBearing(peak + 1.5) }).length, 0);
});
