// The map's imagery Compare: a left and a right imagery layer split by a draggable vertical divider.
// The choices, labels and clip geometry live in compare.js; this file wires them to Leaflet and the page.
// Each side draws in its own pane above the basemap, so the basemap itself is never changed and closing
// Compare leaves it exactly as it was. The right pane is clipped with CSS clip-path to the right of the divider.
import {
  clipPolygon, clipRect, defaultSides, dividerX, fractionAt, sideDay, sideLabel, sideTiles, sourceGroups, stepFraction
} from './compare.js';
import { latestDay } from './gibs.js';

export function createCompareTool({ map, toggle, root, panel, satellite, loadReleases, timeMachineDay = () => null, notify = () => {} }) {
  const byName = name => root.querySelector(`[data-compare="${name}"]`);
  // Above the basemap panes (tiles at 200) and under fire hotspots (350) and results (400). The panes ignore
  // the pointer so the map pans and zooms as usual between them.
  const panes = {};
  for (const [name, zIndex] of [['left', '260'], ['right', '270']]) {
    panes[name] = map.createPane(`compare-${name}`);
    panes[name].style.zIndex = zIndex;
    panes[name].style.pointerEvents = 'none';
  }
  const sides = Object.fromEntries(['left', 'right'].map(name => [name, {
    name,
    pane: `compare-${name}`,
    select: byName(name),
    dayInput: byName(`${name}-day`),
    label: byName(`${name}-label`),
    layer: null
  }]));
  const divider = byName('divider');
  const handle = byName('handle');
  let active = false;
  let fraction = 0.5;
  let releases = null;
  let opening = 0;
  let dragPointer = null;

  function fillPicker(select, list) {
    select.replaceChildren();
    for (const group of sourceGroups(list)) {
      const node = document.createElement('optgroup');
      node.label = group.label;
      for (const option of group.options) node.append(new Option(option.label, option.value));
      select.append(node);
    }
  }

  function updateClip() {
    const size = map.getSize();
    root.style.setProperty('--compare-x', `${dividerX(fraction, size.x)}px`);
    const percent = Math.round(fraction * 100);
    handle.setAttribute('aria-valuenow', String(percent));
    handle.setAttribute('aria-valuetext', `Left imagery on ${percent}% of the map`);
    const origin = map.containerPointToLayerPoint([0, 0]);
    panes.right.style.clipPath = clipPolygon(clipRect({ fraction, width: size.x, height: size.y, origin, side: 'right' }));
  }

  function removeLayer(side) {
    if (side.layer) map.removeLayer(side.layer);
    side.layer = null;
  }

  function showSide(side) {
    const value = side.select.value;
    const dayChoice = sideDay(value, { pickedDay: side.dayInput.value, timeMachineDay: timeMachineDay() });
    side.dayInput.hidden = !dayChoice;
    if (dayChoice) {
      side.dayInput.min = dayChoice.start;
      side.dayInput.max = latestDay();
      side.dayInput.value = dayChoice.day;
      side.dayInput.title = dayChoice.clamped === 'start' ? 'Moved to the first day of this imagery'
        : dayChoice.clamped === 'end' ? 'The newest complete day is yesterday (UTC)' : '';
    }
    const day = dayChoice?.day ?? null;
    const text = sideLabel(value, { releases: releases ?? [], day });
    side.label.textContent = text;
    const tiles = sideTiles(value, { releases: releases ?? [], day, satellite });
    if (side.layer?.options.compareKey === tiles?.key) return;
    removeLayer(side);
    if (!tiles) return;
    let loaded = 0;
    let failed = 0;
    const layer = L.tileLayer(tiles.url, {
      pane: side.pane,
      className: 'atlas-satellite-tiles',
      maxNativeZoom: tiles.maxNativeZoom,
      maxZoom: 19,
      compareKey: tiles.key,
      attribution: tiles.attribution
    });
    layer.on('tileload', () => loaded++);
    layer.on('tileerror', () => failed++);
    // When every tile in view failed, say so in the side's label rather than leaving it blank.
    layer.on('load', () => {
      if (side.layer === layer) side.label.textContent = !loaded && failed ? `${text} · tiles unavailable` : text;
    });
    side.layer = layer.addTo(map);
  }

  async function open() {
    if (active) return;
    active = true;
    const token = ++opening;
    toggle.setAttribute('aria-pressed', 'true');
    root.hidden = false;
    panel.classList.add('is-comparing');
    fraction = 0.5;
    updateClip();
    for (const side of Object.values(sides)) {
      side.select.disabled = true;
      side.dayInput.hidden = true;
      side.dayInput.value = '';
      side.label.textContent = 'Loading imagery list…';
    }
    let list = releases;
    if (!list) {
      try {
        list = await loadReleases();
      } catch {
        list = [];
        notify('Wayback imagery list temporarily unavailable, so Compare offers Satellite and Daily satellite only');
      }
    }
    if (!active || token !== opening) return;
    // An empty list is not kept, so the next Compare tries Wayback again.
    if (list.length) releases = list;
    const defaults = defaultSides(list, timeMachineDay());
    for (const side of Object.values(sides)) {
      fillPicker(side.select, list);
      side.select.value = defaults[side.name];
      side.select.disabled = false;
      showSide(side);
    }
  }

  function close({ focus = false } = {}) {
    if (!active) return;
    active = false;
    opening++;
    dragPointer = null;
    divider.classList.remove('is-dragging');
    for (const side of Object.values(sides)) removeLayer(side);
    panes.right.style.clipPath = '';
    root.hidden = true;
    panel.classList.remove('is-comparing');
    toggle.setAttribute('aria-pressed', 'false');
    if (focus) toggle.focus();
  }

  function moveTo(clientX) {
    const box = map.getContainer().getBoundingClientRect();
    fraction = fractionAt(clientX, box.left, box.width);
    updateClip();
  }

  // Leaflet moves the map pane while panning and zooming, so the clip, which is in that pane's coordinates,
  // follows on every frame.
  map.on('move zoom viewreset zoomend moveend resize', () => {
    if (active) updateClip();
  });

  divider.addEventListener('pointerdown', event => {
    if (!active || event.button > 0) return;
    event.preventDefault();
    divider.setPointerCapture?.(event.pointerId);
    dragPointer = event.pointerId;
    divider.classList.add('is-dragging');
    handle.focus({ preventScroll: true });
    moveTo(event.clientX);
  });
  divider.addEventListener('pointermove', event => {
    if (event.pointerId === dragPointer) moveTo(event.clientX);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    divider.addEventListener(type, event => {
      if (event.pointerId !== dragPointer) return;
      dragPointer = null;
      divider.classList.remove('is-dragging');
    });
  }
  handle.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const next = stepFraction(fraction, event.key, { large: event.shiftKey });
    if (next === null) return;
    event.preventDefault();
    fraction = next;
    updateClip();
  });

  for (const side of Object.values(sides)) {
    side.select.addEventListener('change', () => showSide(side));
    side.dayInput.addEventListener('change', () => showSide(side));
  }

  toggle.addEventListener('click', () => (active ? close() : open()));
  byName('close').addEventListener('click', () => close({ focus: true }));
  // Escape closes Compare unless something else used it first, such as the measure tool, a dialog or the
  // open basemap menu.
  document.addEventListener('keydown', event => {
    if (!active || event.key !== 'Escape' || event.defaultPrevented) return;
    if (document.querySelector('dialog[open]') || event.target.closest?.('details[open]')) return;
    event.preventDefault();
    close({ focus: true });
  });

  return { open, close, get active() { return active; } };
}
