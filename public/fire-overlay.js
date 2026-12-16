// Map wiring for the fire hotspots overlay. The catalog, days and tile URLs live in fire-layer.js.
import { defaultFireSensor, describeFireView, fireAttribution, fireDay, fireDayChoices, fireSensors, fireTileUrl, nextFireLevel, sensorFor } from './fire-layer.js';

// The overlay draws in its own pane between the basemap tiles (200) and result shapes (400), so it sits on top
// of every basemap, vector or raster, and under the results. It ignores the pointer so the map stays usable.
export function createFireOverlay({ map, toggle, bar, timeMachineDay = () => null, formatDay = day => day }) {
  const pane = map.createPane('fire-hotspots');
  pane.style.zIndex = '350';
  pane.style.pointerEvents = 'none';
  const sensorPicker = bar.querySelector('[data-fire="sensor"]');
  const dayPicker = bar.querySelector('[data-fire="day"]');
  const status = bar.querySelector('[data-fire="status"]');
  for (const sensor of fireSensors) sensorPicker.append(new Option(`${sensor.label} (${sensor.pixel})`, sensor.id));
  let active = false;
  let sensorId = defaultFireSensor;
  let choice = 'follow';
  let layer = null;
  // The tile matrix level that last loaded a tile for each sensor, so a fallback is found once.
  const workingLevel = new Map();

  function remove() {
    if (layer) map.removeLayer(layer);
    layer = null;
  }

  function show(level = workingLevel.get(sensorId) ?? sensorFor(sensorId).levels[0]) {
    const day = fireDay({ choice, timeMachineDay: timeMachineDay() });
    status.textContent = describeFireView(sensorId, day, { formatDay });
    const follow = dayPicker.options[0];
    follow.textContent = `Follow time machine · ${formatDay(day)}`;
    // No tiles exist before the sensor's satellite launched, so the note above is all there is to show.
    if (!active || day < sensorFor(sensorId).launched) return remove();
    const url = fireTileUrl(sensorId, day, level);
    if (layer?.options.fireUrl === url) return;
    remove();
    let loaded = 0;
    let failed = 0;
    const next = L.tileLayer(url, {
      pane: 'fire-hotspots',
      fireUrl: url,
      maxNativeZoom: level,
      maxZoom: 19,
      attribution: fireAttribution
    });
    next.on('tileload', () => {
      loaded++;
      workingLevel.set(sensorId, level);
    });
    next.on('tileerror', () => failed++);
    // When every tile in view failed and none has ever loaded at this level, try the sensor's next level.
    next.on('load', () => {
      if (layer !== next || loaded || !failed) return;
      const fallback = workingLevel.has(sensorId) ? null : nextFireLevel(sensorId, level);
      if (fallback != null) show(fallback);
      else status.textContent = 'Fire hotspot tiles from NASA GIBS could not be loaded. Try again later.';
    });
    layer = next.addTo(map);
  }

  function setActive(on) {
    active = on;
    toggle.setAttribute('aria-pressed', String(on));
    bar.hidden = !on;
    if (on) show();
    else remove();
  }

  toggle.addEventListener('click', () => setActive(!active));
  sensorPicker.addEventListener('change', () => {
    sensorId = sensorPicker.value;
    show();
  });
  dayPicker.addEventListener('change', () => {
    choice = dayPicker.value;
    show();
  });

  // Sets the overlay from a shared link: null turns it off, otherwise { sensor, day } with day a fireDayChoices value.
  function restore(state) {
    if (state) {
      sensorId = sensorFor(state.sensor).id;
      choice = fireDayChoices.includes(state.day) ? state.day : 'follow';
      sensorPicker.value = sensorId;
      dayPicker.value = choice;
    }
    setActive(Boolean(state));
  }

  // refresh is called when the time machine date changes.
  return {
    refresh: () => show(),
    restore,
    get active() { return active; },
    get state() { return active ? { sensor: sensorId, day: choice } : null; }
  };
}
