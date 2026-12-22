// The map's travel-time tool: draws how far you can walk, cycle or drive from a point in some minutes, and can
// limit Run query to that area. The request and outline logic live in reach.js; this file wires it to Leaflet.
import { formatArea, polygonArea } from './measure.js';
import { anySignal } from './signals.js';
import { isochroneUrl, maxMinutes, parseMinutes, reachLabel, reachModes, reachText, readIsochrone, searchArea, valhallaAttribution } from './reach.js';

// Fired on the map when a tool that uses the map's tool panel spot opens (range rings and the skyline panorama
// listen for it too), so opening one closes the others.
const clickToolEvent = 'atlas:clicktool';

const modeKey = 'atlas-query-reach-mode';
const minutesKey = 'atlas-query-reach-minutes';

function stored(key, fallback, valid) {
  try {
    const value = localStorage.getItem(key);
    return value != null && valid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function store(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the choice still holds for this visit.
  }
}

// Keys typed into a field belong to that field.
function typingTarget(target) {
  if (!(target instanceof Element)) return false;
  if (target.isContentEditable || target.closest('textarea, select, [contenteditable="true"]')) return true;
  return target.tagName === 'INPUT' && !['checkbox', 'radio', 'button'].includes(target.type);
}

function stat(label, value) {
  const row = document.createElement('div');
  row.append(Object.assign(document.createElement('dt'), { textContent: label }), Object.assign(document.createElement('dd'), { textContent: value }));
  return row;
}

// `markedPoint` returns the coordinate display's marked point ({ lat, lng }) or null. `onLimitChange` runs when
// the search limit turns on or off or its area changes, so the app can say so beside Run query.
export function createReachTool({ map, toggle, panel, markedPoint = () => null, onActivate = () => {}, onLimitChange = () => {}, notify = () => {}, fetcher = (...args) => fetch(...args) }) {
  const byName = name => panel.querySelector(`[data-reach="${name}"]`);
  const modeField = byName('mode');
  const minutesField = byName('minutes');
  const status = byName('status');
  const stats = byName('stats');
  const drawButton = byName('draw');
  const pickButton = byName('pick');
  const limitBox = byName('limit');
  const copyButton = byName('copy');
  const layers = L.layerGroup();
  const shapes = L.layerGroup().addTo(layers);
  const marker = L.marker([0, 0], {
    icon: L.divIcon({ className: 'reach-origin', iconSize: [16, 16], iconAnchor: [8, 8] }),
    draggable: true, keyboard: true, title: 'Travel time start', alt: 'Travel time start', autoPan: true
  }).addTo(layers);
  let active = false;
  let origin = null;
  let from = '';
  let area = null;
  let request = null;
  let picking = false;

  modeField.value = stored(modeKey, 'walk', value => Object.hasOwn(reachModes, value));
  minutesField.value = stored(minutesKey, '15', value => !parseMinutes(value).error);
  minutesField.max = String(maxMinutes);

  function showStatus(message = '', error = false) {
    status.textContent = message;
    status.classList.toggle('error', error);
    status.hidden = !message;
  }

  function limit() {
    return active && area && limitBox.checked ? area.search : null;
  }

  function changed() {
    copyButton.disabled = !area;
    limitBox.disabled = !area;
    onLimitChange(limit());
  }

  function renderStats() {
    const rows = [];
    if (origin) rows.push(stat('Start', `${origin.lat.toFixed(5)}, ${(((origin.lon + 180) % 360 + 360) % 360 - 180).toFixed(5)}`), stat('From', from.charAt(0).toUpperCase() + from.slice(1)));
    if (area) {
      rows.push(stat('Area', `${area.label}, ${formatArea(area.squareMeters)}`));
      if (area.dropped || area.holes) {
        const parts = [];
        if (area.dropped) parts.push(`${area.dropped} small separate ${area.dropped === 1 ? 'piece' : 'pieces'} left out`);
        if (area.holes) parts.push(`${area.holes} ${area.holes === 1 ? 'gap' : 'gaps'} inside searched`);
        rows.push(stat('Outline', parts.join('; ')));
      }
    }
    stats.replaceChildren(...rows);
  }

  // A new start or setting makes the drawn area stale, so it is cleared until Draw area runs again.
  function clearArea() {
    request?.abort();
    request = null;
    area = null;
    shapes.clearLayers();
    drawButton.disabled = false;
    changed();
  }

  function setOrigin(latlng, source) {
    if (!latlng || !(Math.abs(latlng.lat) <= 90) || !Number.isFinite(latlng.lng)) return;
    origin = { lat: latlng.lat, lon: latlng.lng };
    from = source;
    marker.setLatLng([origin.lat, origin.lon]);
    clearArea();
    showStatus('Select Draw area to fetch the travel-time area.');
    renderStats();
  }

  function setPicking(next) {
    picking = next;
    pickButton.setAttribute('aria-pressed', String(picking));
    map.getContainer().classList.toggle('reach-picking', picking);
    if (picking) showStatus('Click the map where the trip starts.');
  }

  async function draw() {
    const minutes = parseMinutes(minutesField.value);
    minutesField.setAttribute('aria-invalid', String(Boolean(minutes.error)));
    if (minutes.error) return showStatus(minutes.error, true);
    if (!origin) return showStatus('Choose a starting point first.', true);
    const mode = modeField.value;
    clearArea();
    const cancel = new AbortController();
    request = cancel;
    drawButton.disabled = true;
    showStatus(`Asking for the ${reachLabel(mode, minutes.value)} area…`);
    try {
      const response = await fetcher(isochroneUrl(origin, mode, minutes.value), { signal: anySignal([cancel.signal, AbortSignal.timeout(20000)]) });
      let answer = null;
      try {
        answer = await response.json();
      } catch {
        // A proxy or error page rather than the service's JSON.
      }
      if (!response.ok && !answer?.error) throw new Error(response.status === 429 ? 'The travel time service is busy. Try again in a minute.' : `The travel time service did not answer (HTTP ${response.status}).`);
      const outline = readIsochrone(answer);
      if (request !== cancel) return;
      const latlngs = outline.ring.map(point => [point.lat, point.lon]);
      const shape = L.polygon(latlngs, { className: 'reach-area', interactive: false });
      shapes.addLayer(shape);
      area = {
        ...outline,
        mode,
        minutes: minutes.value,
        label: reachLabel(mode, minutes.value),
        squareMeters: polygonArea(outline.ring),
        search: searchArea(outline.ring, { mode, minutes: minutes.value, from })
      };
      const bounds = L.latLngBounds(latlngs);
      if (!map.getBounds().contains(bounds)) map.fitBounds(bounds.pad(0.08), { maxZoom: 16 });
      showStatus(limitBox.checked ? `Run query now searches inside the ${area.label} area.` : 'Tick Search inside to limit Run query to this area.');
      renderStats();
      changed();
    } catch (error) {
      if (request !== cancel) return;
      const message = error.name === 'AbortError' ? '' : error.name === 'TimeoutError' ? 'The travel time service took too long. Try again, or a shorter time.'
        : error instanceof TypeError ? 'Could not reach the travel time service. Check your connection or try again later.' : error.message;
      if (message) showStatus(message, true);
    } finally {
      if (request === cancel) request = null;
      drawButton.disabled = false;
    }
  }

  function setActive(next) {
    if (active === next) return;
    active = next;
    toggle.setAttribute('aria-pressed', String(active));
    panel.hidden = !active;
    if (active) {
      onActivate();
      map.fire(clickToolEvent, { tool: 'reach' });
      layers.addTo(map);
      const pin = markedPoint();
      if (pin) setOrigin(pin, 'marked point');
      else setOrigin(map.getCenter(), 'map center');
    } else {
      setPicking(false);
      clearArea();
      map.removeLayer(layers);
      showStatus();
    }
  }

  async function copy() {
    if (!area) return;
    try {
      await navigator.clipboard.writeText(reachText({ ring: area.ring, mode: area.mode, minutes: area.minutes, origin, from }));
      notify('Travel-time area copied');
    } catch {
      notify('Copy failed. Your browser blocked clipboard access.');
    }
  }

  map.on('click', event => {
    if (!active || !picking) return;
    setPicking(false);
    setOrigin(event.latlng, 'map click');
  });
  marker.on('dragend', () => setOrigin(marker.getLatLng(), 'dragged'));
  document.addEventListener('keydown', event => {
    if (!active || event.key !== 'Escape' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (typingTarget(event.target) || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    if (picking) {
      setPicking(false);
      showStatus();
      return;
    }
    setActive(false);
    toggle.focus();
  });
  map.on(clickToolEvent, event => {
    if (event.tool !== 'reach') setActive(false);
  });
  toggle.addEventListener('click', () => setActive(!active));
  byName('close').addEventListener('click', () => {
    setActive(false);
    toggle.focus();
  });
  byName('mark').addEventListener('click', () => {
    const pin = markedPoint();
    if (pin) setOrigin(pin, 'marked point');
    else showStatus('Nothing is marked. Right-click or long-press the map to mark a point, or use Pick on map.', true);
  });
  byName('center').addEventListener('click', () => setOrigin(map.getCenter(), 'map center'));
  pickButton.addEventListener('click', () => setPicking(!picking));
  drawButton.addEventListener('click', draw);
  copyButton.addEventListener('click', copy);
  limitBox.addEventListener('change', () => {
    if (area) showStatus(limitBox.checked ? `Run query now searches inside the ${area.label} area.` : 'Run query searches the map view again.');
    changed();
  });
  modeField.addEventListener('change', () => {
    store(modeKey, modeField.value);
    if (area) clearArea();
  });
  minutesField.addEventListener('change', () => {
    if (!parseMinutes(minutesField.value).error) store(minutesKey, String(parseMinutes(minutesField.value).value));
    if (area) clearArea();
  });
  minutesField.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      draw();
    }
  });
  changed();

  return {
    get active() {
      return active;
    },
    // The outline Run query should stay inside, or null when the limit is off.
    limit,
    attribution: valhallaAttribution,
    setActive,
    close: () => setActive(false)
  };
}
