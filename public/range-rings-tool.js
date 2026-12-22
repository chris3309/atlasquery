// The map's range rings tool: circles of true distance around a point, with an optional bearing line or cone,
// for estimating where something is from a known point. The geometry lives in range-rings.js; this file wires
// it to Leaflet. Colors come from the theme through CSS classes (see .range-ring in styles.css).
import { formatBearing, formatCoordinate } from './measure.js';
import { bearingPath, labelBearing, labelPoint, parseBearing, parseRadii, parseSpread, rangeText, ringPath, wedgePath } from './range-rings.js';

// Fired on the map when a tool that places points with map clicks opens.
export const clickToolEvent = 'atlas:clicktool';

const radiiKey = 'atlas-query-range-radii';
const line = className => ({ className, interactive: false, fill: false });

function readRadii(fallback) {
  try {
    return localStorage.getItem(radiiKey) || fallback;
  } catch {
    return fallback;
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

// `markedPoint` returns the coordinate display's marked point ({ lat, lng }) or null.
export function createRangeRingsTool({ map, toggle, panel, markedPoint = () => null, onActivate = () => {}, notify = () => {} }) {
  const byName = name => panel.querySelector(`[data-range="${name}"]`);
  const fields = { radii: byName('radii'), bearing: byName('bearing'), spread: byName('spread') };
  const stats = byName('stats');
  const status = byName('status');
  const copyButton = byName('copy');
  const layers = L.layerGroup();
  const shapes = L.layerGroup().addTo(layers);
  const marker = L.marker([0, 0], {
    icon: L.divIcon({ className: 'range-center', iconSize: [14, 14], iconAnchor: [7, 7] }),
    draggable: true, keyboard: true, title: 'Range rings center', alt: 'Range rings center', autoPan: true
  }).addTo(layers);
  let active = false;
  let center = null;
  let source = '';
  let current = null;

  fields.radii.value = readRadii(fields.radii.value);

  function showStatus(message = '') {
    status.textContent = message;
    status.classList.toggle('error', Boolean(message));
    status.hidden = !message;
  }

  function label(point, text) {
    shapes.addLayer(L.tooltip({ permanent: true, direction: 'center', className: 'measure-label range-label', interactive: false, opacity: 1 })
      .setLatLng([point.lat, point.lon]).setContent(Object.assign(document.createElement('span'), { textContent: text })));
  }

  function render() {
    if (!active || !center) return;
    shapes.clearLayers();
    marker.setLatLng([center.lat, center.lon]);
    const radii = parseRadii(fields.radii.value);
    const bearing = parseBearing(fields.bearing.value);
    const spread = parseSpread(fields.spread.value);
    const error = radii.error || bearing.error || spread.error ||
      (spread.value != null && bearing.value == null ? 'Enter a bearing for the spread to go either side of.' : null);
    showStatus(error ?? '');
    for (const [name, result] of Object.entries({ radii, bearing, spread })) fields[name].setAttribute('aria-invalid', String(Boolean(result.error)));
    const rings = radii.rings;
    current = { center, source, rings, bearing: bearing.value, spread: bearing.value == null ? null : spread.value };
    const at = labelBearing(current.bearing);
    for (const ring of rings) {
      const { points } = ringPath(center, ring.meters);
      shapes.addLayer(L.polyline(points.map(point => [point.lat, point.lon]), line('range-ring')));
      label(labelPoint(points, at), ring.label);
    }
    const largest = rings.at(-1);
    if (largest && current.bearing != null) {
      if (current.spread != null) {
        const wedge = wedgePath(center, current.bearing, current.spread, largest.meters);
        const latlngs = wedge.points.map(point => [point.lat, point.lon]);
        // A cone holding a pole cannot be filled on this map, so it is drawn as an outline.
        shapes.addLayer(wedge.enclosesPole ? L.polyline([...latlngs, latlngs[0]], line('range-wedge range-wedge-outline')) : L.polygon(latlngs, { className: 'range-wedge', interactive: false }));
      }
      shapes.addLayer(L.polyline(bearingPath(center, current.bearing, largest.meters).map(point => [point.lat, point.lon]), line('range-bearing')));
    }
    const rows = [stat('Center', formatCoordinate(center)), stat('From', source.charAt(0).toUpperCase() + source.slice(1))];
    if (rings.length) rows.push(stat('Rings', rings.length === 1 ? rings[0].label : `${rings.length}, out to ${largest.label}`));
    if (current.bearing != null) {
      rows.push(stat('Bearing', `${formatBearing(current.bearing)} true`));
      if (current.spread != null) rows.push(stat('Cone', `±${current.spread}°, ${formatBearing(current.bearing - current.spread)} to ${formatBearing(current.bearing + current.spread)}`));
    }
    stats.replaceChildren(...rows);
    copyButton.disabled = !rings.length;
  }

  function setCenter(latlng, from) {
    if (!latlng || !(Math.abs(latlng.lat) <= 90) || !Number.isFinite(latlng.lng)) return;
    // The clicked longitude is kept as it is, so rings drawn on a copy of the world east or west of 180° stay there.
    center = { lat: latlng.lat, lon: latlng.lng };
    source = from;
    render();
  }

  function useMark() {
    const pin = markedPoint();
    if (pin) setCenter(pin, 'marked point');
    else showStatus('Nothing is marked. Right-click or long-press the map to mark a point, or click the map to move the center.');
  }

  function setActive(next) {
    if (active === next) return;
    active = next;
    toggle.setAttribute('aria-pressed', String(active));
    panel.hidden = !active;
    map.getContainer().classList.toggle('range-active', active);
    if (active) {
      onActivate();
      // Tells the other tools that place points with map clicks that this one opened (see below).
      map.fire(clickToolEvent, { tool: 'range' });
      layers.addTo(map);
      const pin = markedPoint();
      if (pin) setCenter(pin, 'marked point');
      else setCenter(map.getCenter(), 'map center');
    } else {
      map.removeLayer(layers);
      showStatus();
    }
  }

  async function copy() {
    if (!current?.rings.length) return;
    try {
      await navigator.clipboard.writeText(rangeText(current));
      notify('Range rings copied');
    } catch {
      notify('Copy failed. Your browser blocked clipboard access.');
    }
  }

  map.on('click', event => {
    if (active) setCenter(event.latlng, 'map click');
  });
  // A right-click or long-press marks a point on the coordinate display; the rings follow it while open.
  map.on('contextmenu', event => {
    if (active) setCenter(event.latlng, 'marked point');
  });
  marker.on('dragend', () => setCenter(marker.getLatLng(), 'dragged'));
  document.addEventListener('keydown', event => {
    if (!active || event.key !== 'Escape' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (typingTarget(event.target) || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    setActive(false);
    toggle.focus();
  });
  // Another tool that places points with map clicks opened, so this one closes and a click never moves two.
  // The range rings and skyline tools close each other this way, since neither knows the other in app.js.
  map.on(clickToolEvent, event => {
    if (event.tool !== 'range') setActive(false);
  });
  toggle.addEventListener('click', () => setActive(!active));
  byName('close').addEventListener('click', () => {
    setActive(false);
    toggle.focus();
  });
  byName('mark').addEventListener('click', useMark);
  byName('center').addEventListener('click', () => setCenter(map.getCenter(), 'map center'));
  copyButton.addEventListener('click', copy);
  for (const field of Object.values(fields)) field.addEventListener('input', render);
  fields.radii.addEventListener('change', () => {
    if (parseRadii(fields.radii.value).error) return;
    try {
      localStorage.setItem(radiiKey, fields.radii.value.trim());
    } catch {}
  });

  return {
    get active() {
      return active;
    },
    setActive,
    close: () => setActive(false)
  };
}
