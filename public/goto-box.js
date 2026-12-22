// The map's Go to box: paste coordinates, a grid reference, a plus code or a map link and the map flies there.
// Parsing lives in goto-location.js; this module wires the form, the map control and the G shortcut.
import { describeLocation, parseLocation, zoomFor } from './goto-location.js';
import { markedPointHalo, markedPointStyle } from './map-tool-colors.js';
const idleHint = 'Decimal degrees, DMS, MGRS, UTM, plus code, or a Google Maps or OpenStreetMap link.';

// G opens the box when nothing that takes typing has focus and no modifier is held.
export function isGotoShortcut(event, active) {
  if (String(event.key).toLowerCase() !== 'g' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing) return false;
  if (!active) return true;
  const tag = String(active.tagName ?? '').toUpperCase();
  return !(tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable);
}

// box holds [data-goto="form"], [data-goto="input"], [data-goto="status"] and [data-goto="close"].
// mark(latlng) drops the coordinate display's marked point; without it a plain marker stands in.
export function createGotoBox({ map, toggle, box, mark, notify = () => {} }) {
  if (!map || !toggle || !box) return null;
  const form = box.querySelector('[data-goto="form"]');
  const input = box.querySelector('[data-goto="input"]');
  const status = box.querySelector('[data-goto="status"]');
  const closeButton = box.querySelector('[data-goto="close"]');
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let fallbackMarker = null;

  function showStatus(text, error = false) {
    status.textContent = text;
    box.classList.toggle('is-error', error);
    if (error) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  function open() {
    box.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    input.focus();
    input.select();
  }

  function close() {
    if (box.hidden) return;
    const hadFocus = box.contains(document.activeElement);
    box.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (hadFocus) toggle.focus({ preventScroll: true });
  }

  function markPoint(latlng) {
    if (typeof mark === 'function') {
      mark(latlng);
      return;
    }
    if (fallbackMarker) fallbackMarker.remove();
    fallbackMarker = L.layerGroup([L.circleMarker(latlng, markedPointHalo()), L.circleMarker(latlng, markedPointStyle())]).addTo(map);
  }

  function go() {
    const result = parseLocation(input.value);
    if (result.error) {
      showStatus(result.error, true);
      input.focus();
      return;
    }
    const latlng = { lat: result.lat, lng: result.lng };
    const zoom = zoomFor(result);
    if (reducedMotion?.matches) map.setView(latlng, zoom);
    else map.flyTo(latlng, zoom, { duration: 1.2 });
    markPoint(latlng);
    const line = describeLocation(result);
    showStatus(line);
    close();
    notify(`Moved to ${line}`);
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    go();
  });
  // While typing, say how the text reads once it is valid; reasons wait for Enter so half-typed text is not flagged.
  input.addEventListener('input', () => {
    const text = input.value.trim();
    if (!text) {
      showStatus(idleHint);
      return;
    }
    const result = parseLocation(text);
    showStatus(result.error ? idleHint : `Reads as ${describeLocation(result)}`);
  });
  box.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
  });
  closeButton?.addEventListener('click', close);
  toggle.addEventListener('click', () => {
    if (box.hidden) open();
    else close();
  });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || !isGotoShortcut(event, document.activeElement) || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    open();
  });

  toggle.setAttribute('aria-expanded', 'false');
  showStatus(idleHint);
  return { open, close };
}
