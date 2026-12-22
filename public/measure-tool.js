// The map's measure tool: click to add points, see each leg, the running total and the last bearing,
// and close the shape for its area. The math lives in measure.js; this file wires it to Leaflet.
import { formatArea, formatBearing, formatLength, geodesicPath, measurePath, measurementText, unitSystems, unwrapLon } from './measure.js';
import { casingStyle, mapToolColors } from './map-tool-colors.js';

const unitsKey = 'atlas-query-measure-units';
// Lines take the theme's map tool line color (map-tool-colors.js), each over a halo casing.
const pathStyle = () => ({ color: mapToolColors.line, weight: 2.5, opacity: .95, interactive: false });
const liveStyle = () => ({ color: mapToolColors.line, weight: 2, opacity: .8, dashArray: '5 6', interactive: false });
const areaStyle = () => ({ ...pathStyle(), fillColor: mapToolColors.line, fillOpacity: .14 });
// Two clicks this close together, in screen pixels, are the halves of a double-click.
const doubleClickSlop = 6;

function readUnits() {
  try {
    const stored = localStorage.getItem(unitsKey);
    return unitSystems.includes(stored) ? stored : 'metric';
  } catch {
    return 'metric';
  }
}

function textElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  return node;
}

// Keys typed into a field belong to that field.
function typingTarget(target) {
  if (!(target instanceof Element)) return false;
  if (target.isContentEditable || target.closest('textarea, select, [contenteditable="true"]')) return true;
  return target.tagName === 'INPUT' && !['checkbox', 'radio', 'button'].includes(target.type);
}

export function createMeasureTool({ map, toggle, panel, onActivate = () => {}, notify = () => {} }) {
  const byName = name => panel.querySelector(`[data-measure="${name}"]`);
  const hint = byName('hint');
  const stats = byName('stats');
  const legList = byName('legs');
  const closedInput = byName('closed');
  const layers = L.layerGroup();
  const labels = L.layerGroup().addTo(layers);
  // Each line is a pair: the casing underneath and the line on top, added and removed together.
  const cased = (make, style) => ({ casing: make([], casingStyle(style())), line: make([], style()), style });
  const path = cased(L.polyline, pathStyle);
  const area = cased(L.polygon, areaStyle);
  const live = cased(L.polyline, liveStyle);
  const show = pair => {
    for (const layer of [pair.casing, pair.line]) if (!layers.hasLayer(layer)) layers.addLayer(layer);
  };
  const hide = pair => {
    for (const layer of [pair.casing, pair.line]) if (layers.hasLayer(layer)) layers.removeLayer(layer);
  };
  const setLatLngs = (pair, latlngs) => {
    pair.casing.setLatLngs(latlngs);
    pair.line.setLatLngs(latlngs);
  };
  show(path);
  const cursorLabel = L.tooltip({ permanent: true, direction: 'right', offset: [12, 0], className: 'measure-label measure-cursor', interactive: false, opacity: 1 });
  let active = false;
  let units = readUnits();
  let points = [];
  let markers = [];
  let finished = false;
  let cursor = null;
  let frame = 0;
  let zoomOnDoubleClick = true;
  let current = measurePath([]);

  const closed = () => closedInput.checked && points.length >= 3;
  const length = meters => formatLength(meters, units);

  function updateHint() {
    hint.textContent = !points.length ? 'Click the map to start measuring.' :
      points.length === 1 && !finished ? 'Click the map to add the next point.' :
        !finished ? `Click to add points. Double-click, press Enter or select Finish to end${points.length >= 3 ? ', or click the first point to close the shape' : ''}.` :
          'Drag a point to adjust it, or click the map to start a new measurement.';
  }

  function stat(label, value) {
    const row = document.createElement('div');
    row.append(textElement('dt', null, label), textElement('dd', null, value));
    return row;
  }

  function label(latlng, text, className = '') {
    const content = textElement('span', null, text);
    labels.addLayer(L.tooltip({ permanent: true, direction: 'center', className: `measure-label ${className}`.trim(), interactive: false, opacity: 1 })
      .setLatLng(latlng).setContent(content));
  }

  function renderPanel(result) {
    const rows = [];
    if (result.closed) rows.push(stat('Area', formatArea(result.area, units)), stat('Perimeter', length(result.perimeter)));
    if (result.legs.length) rows.push(stat(result.closed ? 'Path' : 'Distance', length(result.total)));
    if (result.bearing != null) rows.push(stat('Last bearing', formatBearing(result.bearing)));
    rows.push(stat('Points', result.points.toLocaleString()));
    stats.replaceChildren(...rows);
    const items = result.legs.map((leg, index) => textElement('li', null, `${length(leg.distance)} · ${formatBearing(leg.bearing)} · total ${length(leg.total)}`));
    if (result.closed) items.push(textElement('li', 'measure-closing', `${length(result.closingLeg.distance)} · ${formatBearing(result.closingLeg.bearing)} · closing`));
    legList.replaceChildren(...items);
    legList.hidden = !items.length;
    for (const name of ['undo', 'clear']) byName(name).disabled = !points.length;
    byName('copy').disabled = points.length < 2;
    byName('finish').disabled = finished || points.length < 2;
    closedInput.disabled = points.length < 3;
  }

  function render() {
    frame = 0;
    const result = measurePath(points, { closed: closed() });
    current = result;
    const latlngs = [];
    const legPaths = [];
    for (let index = 1; index < points.length; index++) legPaths.push(geodesicPath(points[index - 1], points[index]));
    if (result.closed) legPaths.push(geodesicPath(points.at(-1), points[0]));
    for (const leg of legPaths) {
      for (const point of latlngs.length ? leg.slice(1) : leg) latlngs.push([point.lat, point.lon]);
    }
    labels.clearLayers();
    const [shown, hidden] = result.closed ? [area, path] : [path, area];
    setLatLngs(shown, latlngs);
    hide(hidden);
    show(shown);
    if (result.closed) label(area.line.getBounds().getCenter(), formatArea(result.area, units), 'measure-area');
    const distances = [...result.legs.map(leg => leg.distance), ...(result.closed ? [result.closingLeg.distance] : [])];
    legPaths.forEach((leg, index) => {
      const middle = leg[Math.floor(leg.length / 2)];
      const point = leg.length > 2 ? middle : { lat: (leg[0].lat + leg[1].lat) / 2, lon: (leg[0].lon + leg[1].lon) / 2 };
      label([point.lat, point.lon], length(distances[index]));
    });
    markers.forEach((marker, index) => {
      marker.getElement()?.classList.toggle('closable', index === 0 && !finished && points.length >= 3);
    });
    renderPanel(result);
    renderLive();
    updateHint();
  }

  function scheduleRender() {
    frame ||= requestAnimationFrame(render);
  }

  // The dashed segment from the last point to the cursor, with the leg, new total and bearing beside it.
  function renderLive() {
    if (!active || finished || !points.length || !cursor) {
      hide(live);
      cursorLabel.remove();
      return;
    }
    const last = points.at(-1);
    const target = { lat: cursor.lat, lon: unwrapLon(last.lon, cursor.lng) };
    setLatLngs(live, geodesicPath(last, target).map(point => [point.lat, point.lon]));
    show(live);
    const [leg] = measurePath([last, target]).legs;
    const content = document.createElement('span');
    content.append(
      textElement('strong', null, length(leg.distance)),
      document.createTextNode(` · ${formatBearing(leg.bearing)}`),
      ...(points.length > 1 ? [document.createElement('br'), document.createTextNode(`Total ${length(current.total + leg.distance)}`)] : [])
    );
    cursorLabel.setLatLng(cursor).setContent(content);
    if (!map.hasLayer(cursorLabel)) cursorLabel.addTo(map);
  }

  function addMarker(point, index) {
    const first = index === 0;
    const title = first ? 'First point. Click it to close the shape.' : `Point ${index + 1}`;
    const marker = L.marker([point.lat, point.lon], {
      icon: L.divIcon({ className: `measure-point${first ? ' first' : ''}`, iconSize: [12, 12], iconAnchor: [6, 6] }),
      draggable: true, keyboard: false, title, alt: title, autoPan: true
    });
    marker.on('drag', () => {
      const position = markers.indexOf(marker);
      const { lat, lng } = marker.getLatLng();
      points[position] = { lat, lon: position ? unwrapLon(points[position - 1].lon, lng) : lng };
      scheduleRender();
    });
    marker.on('click', () => {
      const position = markers.indexOf(marker);
      if (finished) return;
      if (position === 0 && points.length >= 3) {
        closedInput.checked = true;
        finish();
      } else if (position === points.length - 1) {
        finish();
      }
    });
    layers.addLayer(marker);
    markers.push(marker);
  }

  function addPoint(latlng) {
    if (finished) clear();
    const point = { lat: latlng.lat, lon: points.length ? unwrapLon(points.at(-1).lon, latlng.lng) : latlng.lng };
    points.push(point);
    addMarker(point, points.length - 1);
    render();
  }

  function removeLast() {
    if (!points.length) return;
    points.pop();
    layers.removeLayer(markers.pop());
    finished = false;
    if (points.length < 3) closedInput.checked = false;
    render();
  }

  function finish() {
    if (points.length < 2) return;
    finished = true;
    render();
  }

  function clear() {
    for (const marker of markers) layers.removeLayer(marker);
    points = [];
    markers = [];
    finished = false;
    closedInput.checked = false;
    render();
  }

  function setActive(next) {
    if (active === next) return;
    active = next;
    toggle.setAttribute('aria-pressed', String(active));
    panel.hidden = !active;
    map.getContainer().classList.toggle('measure-active', active);
    if (active) {
      onActivate();
      zoomOnDoubleClick = map.doubleClickZoom.enabled();
      map.doubleClickZoom.disable();
      layers.addTo(map);
      render();
    } else {
      clear();
      cursor = null;
      renderLive();
      map.removeLayer(layers);
      if (zoomOnDoubleClick) map.doubleClickZoom.enable();
    }
  }

  async function copy() {
    if (points.length < 2) return;
    try {
      await navigator.clipboard.writeText(measurementText(points, { closed: closed(), units }));
      notify('Measurement copied');
    } catch {
      notify('Copy failed. Your browser blocked clipboard access.');
    }
  }

  map.on('click', event => {
    if (active) addPoint(event.latlng);
  });
  map.on('dblclick', event => {
    if (!active) return;
    // The double-click's two clicks each added a point; keep one.
    if (points.length >= 2) {
      const [a, b] = points.slice(-2).map(point => map.latLngToContainerPoint([point.lat, point.lon]));
      if (a.distanceTo(b) <= doubleClickSlop) removeLast();
    }
    L.DomEvent.preventDefault(event.originalEvent);
    finish();
  });
  map.on('mousemove', event => {
    if (!active) return;
    cursor = event.latlng;
    renderLive();
  });
  map.getContainer().addEventListener('mouseleave', () => {
    cursor = null;
    renderLive();
  });
  document.addEventListener('keydown', event => {
    if (!active || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (typingTarget(event.target) || document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (points.length) clear();
      else {
        setActive(false);
        toggle.focus();
      }
    } else if (event.key === 'Backspace' && points.length) {
      event.preventDefault();
      removeLast();
    } else if (event.key === 'Enter' && !event.target.closest?.('button, a, summary, input') && points.length >= 2 && !finished) {
      event.preventDefault();
      finish();
    }
  });

  toggle.addEventListener('click', () => setActive(!active));
  byName('close').addEventListener('click', () => {
    setActive(false);
    toggle.focus();
  });
  byName('undo').addEventListener('click', removeLast);
  byName('finish').addEventListener('click', finish);
  byName('clear').addEventListener('click', clear);
  byName('copy').addEventListener('click', copy);
  closedInput.addEventListener('change', render);
  for (const input of panel.querySelectorAll('[data-measure="units"] input')) {
    input.checked = input.value === units;
    input.addEventListener('change', () => {
      if (!input.checked) return;
      units = input.value;
      try {
        localStorage.setItem(unitsKey, units);
      } catch {}
      render();
    });
  }
  updateHint();

  // Recolors the lines and area for the current theme; the points and labels follow the stylesheet.
  function retheme() {
    for (const pair of [path, area, live]) {
      pair.casing.setStyle(casingStyle(pair.style()));
      pair.line.setStyle(pair.style());
    }
  }

  return {
    get active() {
      return active;
    },
    setActive,
    retheme
  };
}
