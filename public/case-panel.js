// The Case panel in the sidebar and the case pins on the map. Pins, notes and labels stay in this
// browser's storage; export and import move a case between browsers as a GeoJSON file.
// Pin data comes from map results and from people, so every piece of it is set with textContent.
import {
  addPin, caseFileName, caseLabels, caseStorageKey, caseToGeoJSON, createPin, findDuplicate, labelFor, loadCase,
  maxImportBytes, maxNoteLength, maxPins, mergePins, parseCaseFile, parseStoredCase, removePin, restorePin, saveCase, updatePin
} from './case-board.js';
import { coordinateText } from './place-links.js';

const svgNamespace = 'http://www.w3.org/2000/svg';
const undoTime = 10000;
const noteDelay = 400;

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

function button(className, label, iconId) {
  const node = element('button', className);
  node.type = 'button';
  if (iconId) node.append(icon(iconId));
  node.append(document.createTextNode(label));
  return node;
}

function storage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const failingStorage = { getItem() { throw new Error('unavailable'); }, setItem() { throw new Error('unavailable'); } };
const pinIcon = label => L.divIcon({ className: `case-pin case-pin-${label}`, iconSize: [18, 18], iconAnchor: [9, 17], popupAnchor: [0, -15] });
const createdText = created => new Date(created).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// root: an empty <details> in the sidebar. markedPoint() returns the coordinate display's marked
// point ({ lat, lng }) or null.
export function createCaseBoard({ map, root, markedPoint = () => null, notify = () => {} }) {
  if (!root || typeof L === 'undefined') return null;
  const store = storage() ?? failingStorage;
  const loaded = loadCase(store);
  let pins = loaded.pins;
  let lastDeleted = null;
  let undoTimer = 0;
  const rows = new Map();
  const markers = new Map();
  const noteTimers = new Map();
  const layer = L.layerGroup().addTo(map);

  const count = element('span', 'case-count', '0');
  const summary = element('summary', 'case-summary');
  summary.append(icon('i-pin'), element('span', 'case-title', 'Case'), count);
  const pinPoint = button('btn', 'Pin map center', 'i-plus');
  const exportButton = button('btn', 'Export', 'i-download');
  exportButton.title = 'Download the case as GeoJSON';
  const importButton = button('btn', 'Import', 'i-upload');
  importButton.title = 'Add pins from an exported case file';
  const fileInput = element('input');
  fileInput.type = 'file';
  fileInput.accept = '.geojson,.json,application/geo+json,application/json';
  fileInput.hidden = true;
  const actions = element('div', 'case-actions');
  actions.append(pinPoint, exportButton, importButton, fileInput);
  const statusText = element('span');
  const undoButton = button('btn case-undo', 'Undo');
  undoButton.hidden = true;
  const status = element('p', 'case-status');
  status.setAttribute('role', 'status');
  status.append(statusText, undoButton);
  status.hidden = true;
  const empty = element('p', 'case-empty', 'No pins yet. Select Pin to case in a result’s popup, or right-click the map to mark a point and pin it here.');
  const list = element('ol', 'case-list');
  list.setAttribute('aria-label', 'Case pins');
  const note = element('p', 'case-note', 'Pins stay in this browser. Export the case to keep a copy or open it elsewhere.');
  const body = element('div', 'case-body');
  body.append(actions, status, empty, list, note);
  root.replaceChildren(summary, body);
  root.hidden = false;

  function showStatus(message, { error = false, undo = false } = {}) {
    statusText.textContent = message;
    status.classList.toggle('error', error);
    status.hidden = !message;
    undoButton.hidden = !undo;
    if (!undo) lastDeleted = null;
  }

  function persist() {
    if (!saveCase(store, pins)) showStatus('Could not save the case in this browser. Export it to keep a copy.', { error: true });
  }

  function flyTo(pin) {
    const target = [pin.lat, pin.lon];
    const zoom = Math.min(18, Math.max(map.getZoom(), 16));
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) map.setView(target, zoom);
    else map.flyTo(target, zoom, { duration: .8 });
  }

  // Opens the panel and brings a pin's row into view.
  function reveal(id, focusNote = false) {
    const row = rows.get(id);
    if (!row) return;
    root.open = true;
    for (const other of rows.values()) other.classList.toggle('is-current', other === row);
    row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    (focusNote ? row.querySelector('textarea') : row.querySelector('.case-name'))?.focus({ preventScroll: true });
  }

  function markerPopup(id) {
    const pin = pins.find(item => item.id === id);
    const container = element('div', 'case-popup');
    if (!pin) return container;
    container.append(element('h3', null, pin.name));
    const label = element('p', `case-popup-label case-label-${pin.label}`, labelFor(pin.label).name);
    container.append(label);
    if (pin.tag) container.append(element('p', 'case-popup-tag', pin.tag));
    if (pin.note) container.append(element('p', 'case-popup-note', pin.note));
    container.append(element('p', 'case-popup-coords', coordinateText(pin.lat, pin.lon)));
    const show = button('popup-maps-link', 'Show in case');
    show.addEventListener('click', () => {
      map.closePopup();
      reveal(pin.id, true);
    });
    container.append(show);
    return container;
  }

  function renderMarkers() {
    layer.clearLayers();
    markers.clear();
    // Oldest first, so the newest pin draws on top.
    for (const pin of [...pins].reverse()) {
      const marker = L.marker([pin.lat, pin.lon], { icon: pinIcon(pin.label), title: pin.name, alt: pin.name, riseOnHover: true });
      marker.bindPopup(() => markerPopup(pin.id));
      layer.addLayer(marker);
      markers.set(pin.id, marker);
    }
  }

  function saveNote(id, value) {
    clearTimeout(noteTimers.get(id));
    noteTimers.delete(id);
    const result = updatePin(pins, id, { note: value });
    if (!result.pin || pins.find(pin => pin.id === id)?.note === result.pin.note) return;
    pins = result.pins;
    persist();
  }

  function deletePin(id) {
    saveNote(id, rows.get(id)?.querySelector('textarea')?.value ?? '');
    const result = removePin(pins, id);
    if (!result.removed) return;
    pins = result.pins;
    persist();
    render();
    clearTimeout(undoTimer);
    showStatus(`Deleted “${result.removed.name}”.`, { undo: true });
    lastDeleted = { pin: result.removed, index: result.index };
    undoTimer = setTimeout(() => {
      if (lastDeleted?.pin === result.removed) showStatus('');
    }, undoTime);
    const next = list.children[Math.min(result.index, list.children.length - 1)];
    (next?.querySelector('.case-name') ?? undoButton).focus({ preventScroll: true });
  }

  function pinRow(pin) {
    const row = element('li', `case-item case-label-${pin.label}`);
    row.dataset.pin = pin.id;
    const head = element('div', 'case-item-head');
    const dot = element('span', 'case-dot');
    dot.setAttribute('aria-hidden', 'true');
    const name = element('button', 'case-name', pin.name);
    name.type = 'button';
    name.title = 'Show on the map';
    name.addEventListener('click', () => {
      flyTo(pin);
      for (const other of rows.values()) other.classList.toggle('is-current', other === row);
    });
    const remove = element('button', 'btn icon-btn case-delete');
    remove.type = 'button';
    remove.title = 'Delete pin';
    remove.setAttribute('aria-label', `Delete ${pin.name}`);
    remove.append(icon('i-close'));
    remove.addEventListener('click', () => deletePin(pin.id));
    head.append(dot, name, remove);

    const meta = element('p', 'case-meta', [coordinateText(pin.lat, pin.lon), pin.tag, pin.osm ? `${pin.osm.type} ${pin.osm.id}` : ''].filter(Boolean).join(' · '));
    const select = element('select', 'case-label-select');
    select.setAttribute('aria-label', `Label for ${pin.name}`);
    for (const label of caseLabels) select.append(new Option(label.name, label.key));
    select.value = pin.label;
    select.addEventListener('change', () => {
      const result = updatePin(pins, pin.id, { label: select.value });
      if (!result.pin) return;
      pins = result.pins;
      persist();
      row.className = `case-item case-label-${result.pin.label}${row.classList.contains('is-current') ? ' is-current' : ''}`;
      markers.get(pin.id)?.setIcon(pinIcon(result.pin.label));
    });
    const time = element('time', 'case-time', createdText(pin.created));
    time.dateTime = pin.created;
    const details = element('div', 'case-item-details');
    details.append(select, time);

    const text = element('textarea', 'case-note-input');
    text.rows = 2;
    text.maxLength = maxNoteLength;
    text.placeholder = 'Add a note';
    text.setAttribute('aria-label', `Note for ${pin.name}`);
    text.value = pin.note;
    text.addEventListener('input', () => {
      clearTimeout(noteTimers.get(pin.id));
      noteTimers.set(pin.id, setTimeout(() => saveNote(pin.id, text.value), noteDelay));
    });
    text.addEventListener('change', () => saveNote(pin.id, text.value));
    row.append(head, meta, details, text);
    return row;
  }

  function render() {
    rows.clear();
    list.replaceChildren(...pins.map(pin => {
      const row = pinRow(pin);
      rows.set(pin.id, row);
      return row;
    }));
    count.textContent = pins.length.toLocaleString();
    summary.title = `${pins.length.toLocaleString()} ${pins.length === 1 ? 'pin' : 'pins'} in the case`;
    empty.hidden = pins.length > 0;
    list.hidden = !pins.length;
    exportButton.disabled = !pins.length;
    renderMarkers();
  }

  function refreshMarked() {
    const point = markedPoint();
    pinPoint.lastChild.textContent = point ? 'Pin marked point' : 'Pin map center';
    pinPoint.title = point ? 'Add the point marked with a right-click to the case' : 'Add the map center to the case. Right-click the map to mark another point.';
  }

  // Adds a pin and reports the outcome. Returns the pin in the case, or null.
  function add(details) {
    let pin;
    try {
      pin = createPin(details);
    } catch (error) {
      notify(error.message);
      return null;
    }
    const result = addPin(pins, pin);
    if (result.status === 'duplicate') {
      notify(`Already in the case: ${result.pin.name}`);
      reveal(result.pin.id);
      return result.pin;
    }
    if (result.status === 'full') {
      notify(`The case holds up to ${maxPins} pins. Delete some to add more.`);
      return null;
    }
    pins = result.pins;
    persist();
    render();
    notify(`Pinned to case: ${pin.name}`);
    return pin;
  }

  pinPoint.addEventListener('click', () => {
    const marked = markedPoint();
    const point = marked ?? map.getCenter().wrap();
    const place = coordinateText(point.lat, point.lng);
    const pin = add({ name: `${marked ? 'Marked point' : 'Map center'} ${place}`, lat: point.lat, lon: point.lng });
    if (pin) reveal(pin.id, true);
  });

  exportButton.addEventListener('click', () => {
    if (!pins.length) return;
    for (const [id, row] of rows) saveNote(id, row.querySelector('textarea').value);
    const data = caseToGeoJSON(pins);
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/geo+json' }));
    const link = element('a');
    link.href = url;
    link.download = caseFileName();
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showStatus(`Exported ${pins.length.toLocaleString()} ${pins.length === 1 ? 'pin' : 'pins'} as GeoJSON.`);
  });

  importButton.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    if (file.size > maxImportBytes) {
      showStatus('Could not import: the file is too large for a case file.', { error: true });
      return;
    }
    try {
      const { pins: incoming } = parseCaseFile(await file.text());
      const result = mergePins(pins, incoming);
      pins = result.pins;
      if (result.added.length) persist();
      render();
      const parts = [`Imported ${result.added.length.toLocaleString()} ${result.added.length === 1 ? 'pin' : 'pins'}.`];
      if (result.duplicates) parts.push(`${result.duplicates.toLocaleString()} already in the case.`);
      if (result.overLimit) parts.push(`${result.overLimit.toLocaleString()} left out: the case holds up to ${maxPins}.`);
      showStatus(parts.join(' '));
    } catch (error) {
      showStatus(`Could not import: ${error.message}`, { error: true });
    }
  });

  undoButton.addEventListener('click', () => {
    if (!lastDeleted) return;
    clearTimeout(undoTimer);
    const { pin, index } = lastDeleted;
    const result = restorePin(pins, pin, index);
    if (result.status !== 'restored') {
      showStatus(result.status === 'duplicate' ? 'That pin is already back in the case.' : 'Could not restore the pin.', { error: result.status !== 'duplicate' });
      return;
    }
    pins = result.pins;
    persist();
    render();
    showStatus(`Restored “${pin.name}”.`);
    reveal(pin.id);
  });

  // Another tab changed the case: show its version.
  window.addEventListener('storage', event => {
    if (event.key !== caseStorageKey) return;
    const next = parseStoredCase(event.newValue);
    if (next.status === 'unreadable') return;
    pins = next.pins;
    render();
  });

  render();
  refreshMarked();
  if (loaded.status === 'unreadable') {
    showStatus(`The case saved in this browser could not be read, so it starts empty.${loaded.backedUp ? ' A copy of the old data was kept in browser storage.' : ''}`, { error: true });
    notify('The saved case could not be read.');
  } else if (loaded.status === 'partial') {
    showStatus(`${loaded.dropped.toLocaleString()} saved ${loaded.dropped === 1 ? 'pin' : 'pins'} could not be read and ${loaded.dropped === 1 ? 'was' : 'were'} left out.`, { error: true });
  } else if (loaded.status === 'unavailable') {
    showStatus('Browser storage is unavailable, so pins last only until this page closes.', { error: true });
  }

  // A "Pin to case" button for a result's popup.
  function popupButton(details) {
    const node = button('popup-maps-link case-popup-pin', 'Pin to case');
    const sync = () => {
      let probe = null;
      try {
        probe = createPin(details);
      } catch {}
      const existing = probe && findDuplicate(pins, probe);
      node.textContent = existing ? 'In case' : 'Pin to case';
      node.title = existing ? 'Show this result in the case' : 'Save this result to the case with a note';
    };
    sync();
    // A first click pins the result and stays on the map; once pinned, the button opens its row.
    node.addEventListener('click', () => {
      add(details);
      sync();
    });
    return node;
  }

  return { popupButton, refreshMarked, get pins() { return pins; } };
}
