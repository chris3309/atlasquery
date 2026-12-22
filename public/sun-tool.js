import {
  compassPoint, destinationPoint, formatClock, formatOffset, localDay, localDayStart, parseClock, parseOffset,
  shadowBearing, shadowLength, shadowTimes, startingMoment, sunPosition, sunTimes
} from './sun.js';
import { casingStyle, mapToolColors } from './map-tool-colors.js';

// The arrow takes the theme's map tool line color and the shadow its shadow color (map-tool-colors.js),
// both over a halo casing. With the sun down the arrow is dimmed and dashed.
const sunStyle = () => ({ color: mapToolColors.line, weight: 3, opacity: .95, interactive: false });
const shadowStyle = () => ({ color: mapToolColors.shadow, weight: 5, opacity: .9, lineCap: 'butt', interactive: false });
// Longest shadow drawn on the map. Longer ones, with the sun just above the horizon, are reported in text.
const maxShadowDrawn = 50000;

function formatDegrees(value) {
  return `${value.toFixed(1)}°`;
}

function formatLength(meters) {
  if (meters >= 1000) return `${(meters / 1000).toLocaleString(undefined, { maximumFractionDigits: meters >= 10000 ? 0 : 1 })} km`;
  return `${meters.toLocaleString(undefined, { maximumFractionDigits: meters >= 100 ? 0 : 1 })} m`;
}

function bearingText(bearing) {
  return `${formatDegrees(bearing)} (${compassPoint(bearing)})`;
}

// The sun's direction, the shadow and the times of sunrise, solar noon and sunset at a point, with a
// slider that scrubs through the day. The point is set by clicking the map while the tool is open.
export function createSunTool({ map, toggle, panel, photo = () => null, onActivate = () => {} }) {
  const byName = name => panel.querySelector(`[data-sun="${name}"]`);
  const fields = {
    date: byName('date'), time: byName('time'), offset: byName('offset'), slider: byName('slider'), height: byName('height'),
    bearing: byName('bearing'), ratio: byName('ratio')
  };
  const status = byName('status');
  const source = byName('source');
  const hint = byName('hint');
  const readout = byName('readout');
  const matches = byName('matches');
  const layers = L.layerGroup();
  const pointIcon = L.divIcon({ className: 'sun-marker', iconSize: [18, 18], iconAnchor: [9, 9] });
  let active = false;
  let point = null;
  let marker = null;
  let drawn = [];
  let lastDrawing = null;
  let started = false;

  function showStatus(message = '', error = false) {
    status.textContent = message;
    status.classList.toggle('error', error);
    status.hidden = !message;
  }

  // Where the date and time came from, kept until they are set another way.
  function showSource(message = '', warning = false) {
    source.textContent = message;
    source.classList.toggle('warning', warning);
    source.hidden = !message;
  }

  function moment() {
    const offset = parseOffset(fields.offset.value);
    if (offset == null) throw new Error('Enter the UTC offset as +HH:MM or -HH:MM, between -12:00 and +14:00.');
    const dayStart = localDayStart(fields.date.value, offset);
    if (dayStart == null) throw new Error('Choose a date.');
    const minutes = parseClock(fields.time.value);
    if (minutes == null) throw new Error('Choose a time.');
    return { day: fields.date.value, offset, dayStart, minutes, time: dayStart + minutes * 60000 };
  }

  function setMoment({ day, minutes, offset }) {
    fields.date.value = day;
    fields.offset.value = formatOffset(offset);
    setMinutes(minutes);
  }

  function setMinutes(minutes) {
    const whole = Math.max(0, Math.min(1439, Math.round(minutes)));
    fields.time.value = `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
    fields.slider.value = String(whole);
  }

  // Clock time of an event on the chosen offset, marking one that falls on the day before or after.
  function eventText(time, { day, offset }) {
    const eventDay = localDay(time, offset);
    const suffix = eventDay < day ? ' (day before)' : eventDay > day ? ' (next day)' : '';
    return formatClock(time, offset) + suffix;
  }

  function row(term, value, className) {
    const item = document.createElement('div');
    if (className) item.className = className;
    item.append(Object.assign(document.createElement('dt'), { textContent: term }), Object.assign(document.createElement('dd'), { textContent: value }));
    return item;
  }

  function clearDrawing() {
    for (const layer of drawn) layers.removeLayer(layer);
    drawn = [];
    lastDrawing = null;
  }

  // Meters that make a sun arrow about a fifth of the map's height at the current zoom.
  function arrowLength() {
    const size = map.getSize();
    const top = map.containerPointToLatLng([size.x / 2, 0]);
    const bottom = map.containerPointToLatLng([size.x / 2, size.y]);
    return Math.max(1, map.distance(top, bottom) * .2);
  }

  function line(from, to, style) {
    for (const lineStyle of [casingStyle(style, mapToolColors, { opacity: style.opacity * .6 }), style]) {
      const layer = L.polyline([[from.lat, mapLon(from.lon)], [to.lat, mapLon(to.lon)]], lineStyle);
      layers.addLayer(layer);
      drawn.push(layer);
    }
  }

  function draw(position, shadow) {
    clearDrawing();
    lastDrawing = [position, shadow];
    if (!point) return;
    const length = arrowLength();
    const tip = destinationPoint(point.lat, point.lon, position.azimuth, length);
    const sunUp = position.elevation > 0;
    const style = sunUp ? sunStyle() : { ...sunStyle(), opacity: .5, dashArray: '4 6' };
    line(point, tip, style);
    for (const turn of [150, -150]) line(tip, destinationPoint(tip.lat, tip.lon, position.azimuth + turn, length * .14), style);
    if (shadow != null && shadow > 0) {
      line(point, destinationPoint(point.lat, point.lon, shadowBearing(position.azimuth), Math.min(shadow, maxShadowDrawn)), shadowStyle());
    }
  }

  function paintSlider(times, offset, dayStart) {
    // Shades the slider's daylight hours. Times outside the day clamp to its ends.
    const percent = time => `${Math.max(0, Math.min(100, (time - dayStart) / 864000)).toFixed(2)}%`;
    let start = '0%';
    let end = '0%';
    if (times.polar === 'day') end = '100%';
    else if (!times.polar) {
      start = percent(times.sunrise);
      end = percent(times.sunset);
    }
    fields.slider.style.setProperty('--day-start', start);
    fields.slider.style.setProperty('--day-end', end);
    fields.slider.title = `Time of day (UTC${formatOffset(offset)})`;
  }

  function update() {
    if (!active) return;
    let current;
    try {
      current = moment();
    } catch (error) {
      showStatus(error.message, true);
      readout.replaceChildren();
      clearDrawing();
      return;
    }
    showStatus();
    fields.slider.value = String(Math.floor(current.minutes));
    if (!point) {
      readout.replaceChildren();
      clearDrawing();
      return;
    }
    const position = sunPosition(current.time, point.lat, point.lon);
    const times = sunTimes(current.day, current.offset, point.lat, point.lon);
    const heightValue = Number(fields.height.value);
    const height = fields.height.value.trim() !== '' && heightValue >= 0 ? heightValue : null;
    const shadow = height == null ? null : shadowLength(height, position.elevation);
    const rows = [
      row('Sun azimuth', bearingText(position.azimuth)),
      row('Sun elevation', formatDegrees(position.elevation))
    ];
    if (position.elevation <= 0) {
      rows.push(row('Shadow', 'Sun below horizon', 'sun-down'));
    } else {
      const lengthText = height == null ? 'enter a height for its length' : `${formatLength(shadow)} for ${formatLength(height)}${shadow > maxShadowDrawn ? ', drawn to 50 km' : ''}`;
      rows.push(row('Shadow', `${bearingText(shadowBearing(position.azimuth))}, ${lengthText}`, 'sun-shadow'));
    }
    if (times.polar) {
      rows.push(row('Sunrise, sunset', times.polar === 'day' ? 'None: the sun stays up all day' : 'None: the sun stays down all day'));
      rows.push(row(times.polar === 'day' ? 'Solar noon' : 'Solar noon (below horizon)', eventText(times.noon, current)));
    } else {
      rows.push(row('Sunrise', eventText(times.sunrise, current)), row('Solar noon', `${eventText(times.noon, current)}, ${formatDegrees(times.noonElevation)} high`), row('Sunset', eventText(times.sunset, current)));
    }
    readout.replaceChildren(...rows);
    paintSlider(times, current.offset, current.dayStart);
    draw(position, shadow);
  }

  function findTimes() {
    matches.replaceChildren();
    let current;
    try {
      current = moment();
    } catch (error) {
      showStatus(error.message, true);
      return;
    }
    if (!point) {
      showStatus('Place the point first: click the map or use Point at center.', true);
      return;
    }
    const bearing = Number(fields.bearing.value);
    if (fields.bearing.value.trim() === '' || !(bearing >= 0 && bearing <= 360)) {
      showStatus('Enter the shadow bearing in degrees from north, 0 to 360.', true);
      return;
    }
    const ratioText = fields.ratio.value.trim();
    const ratio = ratioText === '' ? null : Number(ratioText);
    if (ratio != null && !(ratio > 0)) {
      showStatus('The height to shadow ratio must be a positive number, such as 0.8.', true);
      return;
    }
    showStatus();
    const found = shadowTimes({ day: current.day, offsetMinutes: current.offset, latitude: point.lat, longitude: point.lon, bearing: bearing % 360, ratio });
    const summary = document.createElement('p');
    summary.className = 'sun-match-summary';
    if (!found.length) {
      summary.textContent = `On ${current.day} a shadow here never points within 1° of ${formatDegrees(bearing % 360)}.`;
      matches.append(summary);
      return;
    }
    const fitting = found.filter(match => match.fits).length;
    summary.textContent = ratio == null
      ? `A shadow here points within 1° of ${formatDegrees(bearing % 360)} at ${found.length === 1 ? 'one time' : `${found.length} times`} on ${current.day}. Select a time to show it.`
      : `${found.length} time${found.length === 1 ? '' : 's'} match the bearing, ${fitting} also match${fitting === 1 ? 'es' : ''} the height to shadow ratio (sun ${formatDegrees(Math.atan(ratio) * 180 / Math.PI)} high, within 2°).`;
    const list = document.createElement('ul');
    list.className = 'sun-match-list';
    for (const match of found) {
      const item = document.createElement('li');
      const button = Object.assign(document.createElement('button'), { type: 'button', className: 'btn' });
      button.textContent = eventText(match.time, current);
      button.title = 'Show this time';
      button.addEventListener('click', () => {
        if (localDay(match.time, current.offset) !== current.day) return;
        setMinutes((match.time - current.dayStart) / 60000);
        update();
      });
      const detail = `within 1° ${eventText(match.from, current)} to ${eventText(match.to, current)} · sun ${formatDegrees(match.elevation)} high, height/shadow ${match.ratio.toFixed(2)}` +
        (match.fits == null ? '' : match.fits ? ' · fits the ratio' : ' · doesn’t fit the ratio');
      item.append(button, Object.assign(document.createElement('span'), { textContent: detail }));
      if (match.fits === false) item.classList.add('sun-match-miss');
      list.append(item);
    }
    matches.append(summary, list);
  }

  // The sun math uses the longitude wrapped to -180..180, but the drawing stays on the copy of the world
  // that was clicked, so a point set after panning past the date line is drawn where it was placed.
  function mapLon(lon) {
    return point.mapLon + ((((lon - point.lon) % 360) + 540) % 360) - 180;
  }

  function setPoint(next) {
    if (!(Math.abs(next.lat) <= 90) || !Number.isFinite(next.lon)) return;
    point = { lat: next.lat, lon: ((((next.lon + 180) % 360) + 360) % 360) - 180, mapLon: next.lon };
    if (marker) marker.setLatLng([point.lat, point.mapLon]);
    else {
      marker = L.marker([point.lat, point.mapLon], { icon: pointIcon, draggable: true, keyboard: true, title: 'Shadow point', alt: 'Shadow point', autoPan: true });
      marker.on('dragend', () => {
        const { lat, lng } = marker.getLatLng();
        setPoint({ lat, lon: lng });
      });
      layers.addLayer(marker);
    }
    hint.textContent = 'Click the map or drag the marker to move the point. The arrow points at the sun.';
    matches.replaceChildren();
    update();
  }

  // Starts from the photo's capture time and GPS position when it has them, otherwise now at the point.
  function usePhoto() {
    const metadata = photo();
    const start = startingMoment(metadata?.taken);
    setMoment(start);
    if (metadata?.location) setPoint({ lat: metadata.location.latitude, lon: metadata.location.longitude });
    else update();
    refreshPhotoButton();
    showSource(!start.fromPhoto ? '' : start.offsetKnown
      ? 'Date, time and UTC offset are from the photo.'
      : 'Date and time are from the photo, which recorded no UTC offset. This browser\'s offset is filled in: set the offset for where it was taken.', !start.offsetKnown);
  }

  function refreshPhotoButton() {
    byName('photo').hidden = !photo()?.taken?.time;
  }

  function center() {
    const { lat, lng } = map.getCenter();
    return { lat, lon: lng };
  }

  function setActive(next) {
    if (active === next) return;
    active = next;
    toggle.setAttribute('aria-pressed', String(active));
    panel.hidden = !active;
    map.getContainer().classList.toggle('sun-active', active);
    if (active) {
      onActivate();
      layers.addTo(map);
      if (!started) {
        started = true;
        usePhoto();
        if (!point) setPoint(center());
      } else {
        refreshPhotoButton();
        update();
      }
    } else {
      map.removeLayer(layers);
    }
  }

  map.on('click', event => {
    if (active) setPoint({ lat: event.latlng.lat, lon: event.latlng.lng });
  });
  map.on('zoomend', () => update());
  toggle.addEventListener('click', () => setActive(!active));
  byName('close').addEventListener('click', () => {
    setActive(false);
    toggle.focus();
  });
  byName('center').addEventListener('click', () => setPoint(center()));
  byName('now').addEventListener('click', () => {
    setMoment(startingMoment(null));
    showSource();
    update();
  });
  byName('photo').addEventListener('click', usePhoto);
  fields.slider.addEventListener('input', () => {
    setMinutes(Number(fields.slider.value));
    update();
  });
  for (const name of ['date', 'time', 'offset', 'height']) fields[name].addEventListener('input', update);
  fields.offset.addEventListener('change', () => {
    const offset = parseOffset(fields.offset.value);
    if (offset != null) fields.offset.value = formatOffset(offset);
  });
  byName('find').addEventListener('click', findTimes);
  for (const name of ['bearing', 'ratio']) {
    fields[name].addEventListener('keydown', event => {
      if (event.key === 'Enter') findTimes();
    });
  }

  return {
    get active() {
      return active;
    },
    close: () => setActive(false),
    // Redraws the arrow and shadow in the current theme's colors.
    retheme() {
      if (active && lastDrawing) draw(...lastDrawing);
    },
    // Shows or hides "Photo time" when a photo is added or removed.
    photoChanged: refreshPhotoButton
  };
}
