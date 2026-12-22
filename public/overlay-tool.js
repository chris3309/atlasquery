// The Overlay files tool: opens GeoJSON, KML and GPX files from this computer and draws them over the map as
// reference layers, such as a track from a GPS logger, places from Google My Maps or areas from a GIS tool.
// overlay-files.js reads the files; this file draws them and runs the panel. Files are read in the browser
// and nothing is sent anywhere. Overlays stay on the map when the panel closes, until they are removed.
import { countsText, featureLabel, isOverlayFile, overlayLimits, OverlayFileError, parseOverlayFile } from './overlay-files.js';

// Shares the map's tool panel spot with range rings, the skyline panorama and the travel-time area.
const clickToolEvent = 'atlas:clicktool';

// Colors that stay readable on the dark, light and satellite basemaps, one per file in turn.
export const overlayColors = ['#f5a524', '#e0569b', '#5fd068', '#3fc5f0', '#ff7a45', '#b08cff'];
export const overlayColor = index => overlayColors[((index % overlayColors.length) + overlayColors.length) % overlayColors.length];

// The rows a feature's popup lists: its properties as text, without the one used as its label, at most `max`.
export function popupRows(properties = {}, label, max = 12) {
  const rows = Object.entries(properties)
    .filter(([key, value]) => value !== '' && !(['name', 'Name', 'NAME', 'title', 'label'].includes(key) && String(value).trim() === label))
    .map(([key, value]) => [key, String(value)]);
  return { rows: rows.slice(0, max), more: Math.max(0, rows.length - max) };
}

function popupContent(feature) {
  const label = featureLabel(feature.properties, feature.geometry);
  const box = document.createElement('div');
  box.className = 'overlay-popup';
  box.append(Object.assign(document.createElement('h3'), { textContent: label }));
  const { rows, more } = popupRows(feature.properties, label);
  if (rows.length) {
    const list = document.createElement('dl');
    for (const [key, value] of rows) {
      list.append(Object.assign(document.createElement('dt'), { textContent: key }), Object.assign(document.createElement('dd'), { textContent: value }));
    }
    box.append(list);
  }
  if (more) box.append(Object.assign(document.createElement('p'), { className: 'overlay-popup-more', textContent: `${more} more ${more === 1 ? 'property' : 'properties'}` }));
  return box;
}

export function createOverlayTool({ map, toggle, panel, dropZone, onActivate = () => {}, notify = () => {} }) {
  const byName = name => panel.querySelector(`[data-overlay="${name}"]`);
  const list = byName('list');
  const status = byName('status');
  const clearButton = byName('clear');
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = '.geojson,.json,.kml,.gpx,application/geo+json,application/vnd.google-earth.kml+xml,application/gpx+xml';
  input.hidden = true;
  panel.append(input);
  const overlays = [];
  let drawn = 0;
  let open = false;

  function showStatus(message = '', error = false) {
    status.textContent = message;
    status.classList.toggle('error', error);
    status.hidden = !message;
  }

  function fit(overlay) {
    const bounds = overlay.layer.getBounds();
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 17 });
  }

  function render() {
    list.replaceChildren(...overlays.map(overlay => {
      const row = document.createElement('li');
      row.className = 'overlay-row';
      row.style.setProperty('--overlay', overlay.color);
      const swatch = Object.assign(document.createElement('span'), { className: 'overlay-swatch' });
      swatch.setAttribute('aria-hidden', 'true');
      const text = Object.assign(document.createElement('div'), { className: 'overlay-text' });
      const name = Object.assign(document.createElement('strong'), { textContent: overlay.name, title: overlay.name });
      const notes = [countsText(overlay.counts)];
      if (overlay.skipped) notes.push(`${overlay.skipped.toLocaleString('en-US')} without coordinates left out`);
      if (overlay.truncated) notes.push('cut off at the size limit');
      text.append(name, Object.assign(document.createElement('span'), { textContent: notes.join(' · ') }));
      const button = (label, title, action) => {
        const element = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: label, title });
        element.setAttribute('aria-label', `${title}: ${overlay.name}`);
        element.addEventListener('click', action);
        return element;
      };
      const actions = Object.assign(document.createElement('div'), { className: 'overlay-actions' });
      const visible = button(overlay.visible ? 'Hide' : 'Show', overlay.visible ? 'Hide this overlay' : 'Show this overlay', () => {
        overlay.visible = !overlay.visible;
        if (overlay.visible) overlay.layer.addTo(map);
        else overlay.layer.remove();
        render();
        list.querySelector(`[data-overlay-id="${overlay.id}"] [data-action="visible"]`)?.focus();
      });
      visible.dataset.action = 'visible';
      actions.append(
        button('Fit', 'Fit the map to this overlay', () => fit(overlay)),
        visible,
        button('Remove', 'Remove this overlay', () => remove(overlay))
      );
      row.dataset.overlayId = String(overlay.id);
      row.append(swatch, text, actions);
      return row;
    }));
    list.hidden = !overlays.length;
    clearButton.hidden = overlays.length < 2;
  }

  function remove(overlay) {
    const index = overlays.indexOf(overlay);
    if (index < 0) return;
    overlay.layer.remove();
    overlays.splice(index, 1);
    render();
    showStatus(`Removed ${overlay.name}.`);
    byName('open').focus();
  }

  function draw(name, parsed) {
    const color = overlayColor(drawn);
    const id = ++drawn;
    // Lines and areas take the path options given to L.geoJSON itself. A `style` option would also restyle
    // the point markers, washing their fill out to the areas' light tint.
    const layer = L.geoJSON({ type: 'FeatureCollection', features: parsed.features }, {
      color, weight: 2.5, opacity: 0.95, fillColor: color, fillOpacity: 0.14, className: 'overlay-shape',
      pointToLayer: (feature, latlng) => L.circleMarker(latlng, { radius: 5.5, color: '#10151c', weight: 1.5, fillColor: color, fillOpacity: 0.95, className: 'overlay-point' }),
      onEachFeature: (feature, shape) => {
        shape.bindPopup(() => popupContent(feature), { maxWidth: 320 });
        shape.bindTooltip(featureLabel(feature.properties, feature.geometry), { sticky: true, direction: 'top', opacity: 0.95 });
      }
    }).addTo(map);
    const overlay = { id, name, color, layer, visible: true, counts: parsed.counts, skipped: parsed.skipped, truncated: parsed.truncated };
    overlays.push(overlay);
    return overlay;
  }

  // Reads each file in turn and draws the ones that work, then says what happened: in the panel when it is
  // open, or in a toast for a drop on the map, so a drop doesn't close a tool that is in use.
  async function addFiles(files) {
    const chosen = Array.from(files ?? []);
    if (!chosen.length) return;
    const problems = [];
    let last = null;
    let count = 0;
    for (const file of chosen) {
      if (!isOverlayFile(file)) {
        problems.push(`${file.name}: open a GeoJSON, KML or GPX file.`);
        continue;
      }
      if (file.size > overlayLimits.bytes) {
        problems.push(`${file.name}: the file is larger than 25 MB.`);
        continue;
      }
      if (open) showStatus(`Reading ${file.name}…`);
      try {
        last = draw(file.name, parseOverlayFile(file.name, await file.text()));
        count += 1;
      } catch (error) {
        problems.push(`${file.name}: ${error instanceof OverlayFileError ? error.message : 'the file could not be read.'}`);
      }
    }
    render();
    if (last) fit(last);
    const message = [
      count === 1 ? `Added ${last.name}: ${countsText(last.counts)}.` : count ? `Added ${count} files.` : '',
      ...problems
    ].filter(Boolean).join(' ');
    if (open) showStatus(message, problems.length > 0);
    else notify(count ? `${message} Overlay files in Map tools lists ${count === 1 ? 'it' : 'them'}.` : message);
  }

  function setOpen(next) {
    if (next === open) return;
    open = next;
    panel.hidden = !open;
    toggle.setAttribute('aria-pressed', String(open));
    if (open) {
      onActivate();
      map.fire(clickToolEvent, { tool: 'overlay' });
      render();
    } else {
      showStatus();
    }
  }

  toggle.addEventListener('click', () => {
    setOpen(!open);
    if (open) byName('open').focus();
  });
  byName('close').addEventListener('click', () => {
    setOpen(false);
    toggle.focus();
  });
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    setOpen(false);
    toggle.focus();
  });
  byName('open').addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = '';
    addFiles(files);
  });
  clearButton.addEventListener('click', () => {
    for (const overlay of overlays) overlay.layer.remove();
    overlays.length = 0;
    render();
    showStatus('Removed every overlay.');
    byName('open').focus();
  });
  map.on(clickToolEvent, event => {
    if (event.tool !== 'overlay') setOpen(false);
  });

  // Files dropped on the map are opened as overlays. Any file drag over the map is taken, since its names
  // can't be read until the drop; a drop with no overlay file says what the map takes.
  if (dropZone) {
    let depth = 0;
    // A file input inside the map panel (Skyline's Overlay a photo) takes its own drops.
    const isFileDrag = event => Array.from(event.dataTransfer?.types ?? []).includes('Files') &&
      !(event.target?.tagName === 'INPUT' && event.target.type === 'file');
    dropZone.addEventListener('dragenter', event => {
      if (!isFileDrag(event)) return;
      depth += 1;
      dropZone.classList.add('overlay-dragging');
    });
    dropZone.addEventListener('dragleave', event => {
      if (!isFileDrag(event)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) dropZone.classList.remove('overlay-dragging');
    });
    dropZone.addEventListener('dragover', event => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    });
    dropZone.addEventListener('drop', event => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      depth = 0;
      dropZone.classList.remove('overlay-dragging');
      const files = Array.from(event.dataTransfer.files ?? []);
      if (files.some(isOverlayFile)) addFiles(files);
      else if (files.some(file => file.type?.startsWith('image/'))) notify('The map takes GeoJSON, KML and GPX files. To add a photo, drop it on the photo box in Where was this taken?');
      else notify('The map takes GeoJSON, KML and GPX files.');
    });
  }

  render();
  return {
    get open() { return open; },
    close: () => setOpen(false),
    addFiles,
    count: () => overlays.length
  };
}
