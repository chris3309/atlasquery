import { formatCoordinate, formatDecimal, formatLabels, formatNames, formatZoom, metersPerPixel, nextFormat, scaleBar, wrapLongitude } from './coordinates.js';
import { markedPointHalo, markedPointStyle } from './map-tool-colors.js';

const svgNamespace = 'http://www.w3.org/2000/svg';
const formatKey = 'atlas-query-coordinate-format';
const sourceLabels = { cursor: 'CUR', pin: 'PIN', center: 'CTR' };
const sourceNames = { cursor: 'cursor', pin: 'marked point', center: 'map center' };

// What the display reads: the cursor while it is over the map, then the point marked by right-click or long-press, then the map center.
export function hudReading({ cursor, pin, center, hover }) {
  if (hover && cursor) return { source: 'cursor', point: cursor };
  if (pin) return { source: 'pin', point: pin };
  return { source: 'center', point: center };
}

// The copy button takes the marked point, or the map center when nothing is marked, never the moving cursor.
export function copyTarget({ pin, center }) {
  return pin ? { source: 'pin', point: pin } : { source: 'center', point: center };
}

// Text to copy in the chosen format. MGRS has no value near the poles, so decimal degrees stand in there.
export function copyText(format, point) {
  return formatCoordinate(format, point.lat, point.lng) || formatDecimal(point.lat, point.lng);
}

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content != null) node.textContent = content;
  return node;
}

function icon(id) {
  const svg = document.createElementNS(svgNamespace, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(svgNamespace, 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}

function storedFormat() {
  try {
    const value = localStorage.getItem(formatKey);
    return formatLabels[value] ? value : 'dd';
  } catch {
    return 'dd';
  }
}

// A heads-up coordinate display in the map's lower-left corner. Devices without hover get a compact center readout.
export function createCoordinateHud({ map, element: root, onPinChange = () => {} }) {
  if (!root || typeof L === 'undefined') return null;
  const hoverQuery = window.matchMedia?.('(any-hover: hover)');
  let format = storedFormat();
  let cursor = null;
  let pin = null;
  let pinMarker = null;
  let frame = 0;
  let flashTimer = 0;

  const readout = element('button', 'coord-hud-readout');
  readout.type = 'button';
  readout.dataset.hud = 'format';
  const formatTag = element('span', 'coord-hud-tag');
  const sourceTag = element('span', 'coord-hud-source');
  const value = element('span', 'coord-hud-value');
  const hint = element('span', 'sr-only');
  readout.append(formatTag, sourceTag, value, hint);
  const copy = element('button', 'coord-hud-icon coord-hud-copy');
  copy.type = 'button';
  copy.dataset.hud = 'copy';
  copy.append(icon('i-copy'));
  const clear = element('button', 'coord-hud-icon');
  clear.type = 'button';
  clear.hidden = true;
  clear.title = 'Clear marked point';
  clear.setAttribute('aria-label', 'Clear marked point');
  clear.append(icon('i-close'));
  const top = element('div', 'coord-hud-row');
  top.append(readout, copy, clear);
  const zoom = element('span', 'coord-hud-zoom');
  const bar = element('span', 'coord-hud-bar');
  const barLabel = element('span', 'coord-hud-bar-label');
  const scale = element('span', 'coord-hud-scale');
  scale.append(bar, barLabel);
  const meta = element('div', 'coord-hud-row coord-hud-meta');
  meta.setAttribute('aria-hidden', 'true');
  meta.append(zoom, scale);
  // Only copy results are announced, so screen readers are not flooded as the cursor moves.
  const status = element('span', 'sr-only');
  status.setAttribute('aria-live', 'polite');
  root.replaceChildren(top, meta, status);

  const canHover = () => hoverQuery ? hoverQuery.matches : true;
  const center = () => {
    const { lat, lng } = map.getCenter();
    return { lat, lng: wrapLongitude(lng) };
  };

  function render() {
    frame = 0;
    const hover = canHover();
    root.classList.toggle('is-compact', !hover);
    const { source, point } = hudReading({ cursor, pin, center: center(), hover });
    const text = formatCoordinate(format, point.lat, point.lng);
    formatTag.textContent = formatLabels[format];
    sourceTag.textContent = sourceLabels[source];
    value.textContent = text || 'Polar · no MGRS';
    readout.classList.toggle('is-empty', !text);
    hint.textContent = `, ${sourceNames[source]} in ${formatNames[format]}. Select to change the format.`;
    readout.title = `${formatNames[format]} of the ${sourceNames[source]}. Click to switch format (${formatNames[nextFormat(format)]} next). Right-click or long-press the map to mark a point.`;
    const target = copyTarget({ pin, center: center() });
    copy.title = `Copy the ${sourceNames[target.source]}`;
    copy.setAttribute('aria-label', `Copy the ${sourceNames[target.source]} coordinate`);
    clear.hidden = !pin;
    const level = map.getZoom();
    zoom.textContent = formatZoom(level);
    const fit = scaleBar(metersPerPixel(map.getCenter().lat, level), 84);
    bar.style.width = fit ? `${Math.round(fit.pixels)}px` : '0';
    barLabel.textContent = fit ? fit.label : '';
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(render);
  }

  function setPin(latlng) {
    pin = latlng ? { lat: latlng.lat, lng: wrapLongitude(latlng.lng) } : null;
    // The marked point is a ring in the theme's map tool accent over a halo (map-tool-colors.js).
    if (pinMarker) pinMarker.remove();
    pinMarker = pin ? L.layerGroup([L.circleMarker(latlng, markedPointHalo()), L.circleMarker(latlng, markedPointStyle())]).addTo(map) : null;
    schedule();
    onPinChange(pin);
  }

  function announce(message) {
    status.textContent = '';
    // A fresh text node after clearing makes a repeated message announce again.
    setTimeout(() => { status.textContent = message; }, 30);
  }

  readout.addEventListener('click', () => {
    format = nextFormat(format);
    try { localStorage.setItem(formatKey, format); } catch {}
    render();
  });
  copy.addEventListener('click', async () => {
    const { source, point } = copyTarget({ pin, center: center() });
    const text = copyText(format, point);
    clearTimeout(flashTimer);
    root.classList.remove('is-copied', 'is-copy-failed');
    try {
      await navigator.clipboard.writeText(text);
      root.classList.add('is-copied');
      announce(`Copied the ${sourceNames[source]}: ${text}`);
    } catch {
      root.classList.add('is-copy-failed');
      announce('Could not copy. Your browser blocked clipboard access.');
    }
    flashTimer = setTimeout(() => root.classList.remove('is-copied', 'is-copy-failed'), 900);
  });
  clear.addEventListener('click', () => {
    setPin(null);
    readout.focus();
  });

  map.on('mousemove', event => {
    if (!canHover()) return;
    cursor = event.latlng;
    schedule();
  });
  map.on('mouseout', () => {
    cursor = null;
    schedule();
  });
  // Leaflet turns a long-press on touch screens into contextmenu, and stops the browser menu on the map.
  map.on('contextmenu', event => setPin(event.latlng));
  map.on('move zoom zoomend moveend', schedule);
  hoverQuery?.addEventListener?.('change', schedule);

  root.hidden = false;
  render();
  // Recolors the marked point for the current theme.
  function retheme() {
    const [halo, ring] = pinMarker?.getLayers() ?? [];
    halo?.setStyle(markedPointHalo());
    ring?.setStyle(markedPointStyle());
  }

  return { setPin, render, retheme, getPin: () => pin };
}
