import { terrainTileTemplate, maxTerrainZoom } from './terrain.js';
import {
  cameraFromLeaflet, clampExaggeration, defaultBearing, defaultPitch, describeResults3d, exaggerationKey, formatExaggeration,
  hillshadeFor, inertExcept, maxExaggeration, minExaggeration, orbitBearing, orbitKey, orbitPreference, results3d, skyFor, tileTemplate, vectorStyleUrl
} from './terrain-3d-model.js';

const accent = '#5ce4c8';
const terrainAttribution = 'Terrain: <a href="https://registry.opendata.aws/terrain-tiles/">AWS Terrain Tiles</a>';
const demSource = (attribution) => ({ type: 'raster-dem', tiles: [terrainTileTemplate], tileSize: 256, maxzoom: maxTerrainZoom, encoding: 'terrarium', ...(attribution ? { attribution } : {}) });
const svgNs = 'http://www.w3.org/2000/svg';

function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the control still works for this visit.
  }
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function webglAvailable() {
  try {
    const context = document.createElement('canvas').getContext('webgl2');
    if (!context) return false;
    context.getExtension('WEBGL_lose_context')?.loseContext();
    return typeof globalThis.maplibregl?.Map === 'function';
  } catch {
    return false;
  }
}

function compassIcon() {
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const north = document.createElementNS(svgNs, 'path');
  north.setAttribute('d', 'M12 3 15.2 12H8.8L12 3Z');
  north.setAttribute('class', 'terrain-3d-needle-north');
  const south = document.createElementNS(svgNs, 'path');
  south.setAttribute('d', 'M12 21 8.8 12h6.4L12 21Z');
  south.setAttribute('class', 'terrain-3d-needle-south');
  svg.append(north, south);
  return svg;
}

// Builds the overlay once: a full-map stage for MapLibre and a glass control bar.
function buildOverlay() {
  const root = element('section', 'terrain-3d');
  root.id = 'terrain-3d';
  root.hidden = true;
  root.setAttribute('aria-label', '3D terrain view');
  const stage = element('div', 'terrain-3d-stage');
  const veil = element('div', 'terrain-3d-veil');
  veil.setAttribute('aria-hidden', 'true');
  const loading = element('p', 'terrain-3d-loading', 'Raising terrain…');
  const fallback = element('div', 'terrain-3d-fallback');
  fallback.hidden = true;
  const fallbackTitle = element('strong', null, '3D view unavailable');
  const fallbackText = element('p', null, 'The 3D view needs WebGL 2, which this browser or device does not offer right now. The 2D map still works.');
  fallback.append(fallbackTitle, fallbackText);

  const bar = element('div', 'terrain-3d-bar');
  const title = element('div', 'terrain-3d-title');
  const badge = element('span', 'terrain-3d-badge', '3D');
  const titleText = element('div', 'terrain-3d-title-text');
  const heading = element('h2', null, 'Terrain');
  const count = element('p', 'terrain-3d-count');
  titleText.append(heading, count);
  title.append(badge, titleText);

  const sliderLabel = element('label', 'terrain-3d-slider');
  const sliderName = element('span', null, 'Relief');
  const slider = element('input');
  slider.type = 'range';
  slider.min = String(minExaggeration);
  slider.max = String(maxExaggeration);
  slider.step = '0.1';
  slider.setAttribute('aria-label', 'Terrain exaggeration');
  const sliderValue = element('output', 'terrain-3d-value');
  sliderLabel.append(sliderName, slider, sliderValue);

  const orbit = element('button', 'terrain-3d-button terrain-3d-orbit', 'Orbit');
  orbit.type = 'button';
  orbit.setAttribute('aria-pressed', 'false');
  const compass = element('button', 'terrain-3d-button terrain-3d-compass');
  compass.type = 'button';
  compass.setAttribute('aria-label', 'Reset north and tilt');
  compass.title = 'Reset north and tilt';
  const needle = compassIcon();
  compass.append(needle);
  const close = element('button', 'terrain-3d-button terrain-3d-close', 'Back to 2D');
  close.type = 'button';
  close.setAttribute('aria-keyshortcuts', 'Escape');
  close.title = 'Back to the 2D map (Esc)';

  const hint = element('p', 'terrain-3d-hint', 'Drag to pan. Right-drag or Ctrl-drag to rotate and tilt.');
  const status = element('p', 'terrain-3d-status');
  status.setAttribute('role', 'status');
  status.hidden = true;

  bar.append(title, sliderLabel, orbit, compass, close);
  root.append(stage, veil, loading, fallback, bar, hint, status);
  return { root, stage, loading, fallback, count, slider, sliderValue, orbit, compass, needle, close, status };
}

// The "3D" button opens a tilted MapLibre terrain view of the current Leaflet map area in its own overlay.
// `features` returns the current result GeoJSON features; `basemap` returns { name, tiles }, where tiles
// is the Leaflet tile layer showing (imagery or the raster street fallback) or null for the vector map.
export function createTerrain3d({ map, toggle, container, features, basemap }) {
  const ui = buildOverlay();
  container.append(ui.root);
  const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const reduced = () => Boolean(motion?.matches);
  let view = null;
  let frame = 0;
  let lastTick = 0;
  let pausedUntil = 0;
  let orbitOn = orbitPreference(readStorage(orbitKey));
  let exaggeration = clampExaggeration(readStorage(exaggerationKey));
  let openZoom = map.getZoom();
  let restoreInert = () => {};

  ui.slider.value = String(exaggeration);
  ui.sliderValue.textContent = formatExaggeration(exaggeration);

  function showStatus(message = '') {
    ui.status.textContent = message;
    ui.status.hidden = !message;
  }

  function syncOrbitButton() {
    const blocked = reduced();
    const active = orbitOn && !blocked;
    ui.orbit.setAttribute('aria-pressed', String(active));
    ui.orbit.disabled = blocked;
    ui.orbit.title = blocked ? 'Orbit is off because your system asks for reduced motion' : active ? 'Stop orbiting' : 'Slowly orbit the view';
    ui.root.classList.toggle('is-orbiting', active);
    cancelAnimationFrame(frame);
    frame = 0;
    if (active && view) {
      lastTick = performance.now();
      frame = requestAnimationFrame(tick);
    }
  }

  function tick(now) {
    frame = 0;
    if (!view || !orbitOn || reduced()) return;
    const elapsed = now - lastTick;
    lastTick = now;
    if (now >= pausedUntil && !view.isMoving()) view.setBearing(orbitBearing(view.getBearing(), elapsed));
    frame = requestAnimationFrame(tick);
  }

  function refresh() {
    if (!view) return;
    const result = results3d(features(), { zoom: openZoom });
    ui.count.textContent = describeResults3d(result);
    view.getSource('atlas-3d-results')?.setData(result.collection);
  }

  function addOverlays(name) {
    const style = view.getStyle();
    const firstSymbol = style.layers.find(layer => layer.type === 'symbol')?.id;
    if (!view.getSource('atlas-3d-dem')) view.addSource('atlas-3d-dem', demSource(terrainAttribution));
    if (!view.getSource('atlas-3d-hillshade')) view.addSource('atlas-3d-hillshade', demSource());
    view.addLayer({ id: 'atlas-3d-hillshade', type: 'hillshade', source: 'atlas-3d-hillshade', paint: hillshadeFor(name) }, firstSymbol);
    view.setTerrain({ source: 'atlas-3d-dem', exaggeration });
    view.setSky(skyFor(name));

    view.addSource('atlas-3d-results', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    const kind = value => ['==', ['get', 'kind'], value];
    view.addLayer({ id: 'atlas-3d-areas', type: 'fill-extrusion', source: 'atlas-3d-results', filter: kind('area'),
      paint: { 'fill-extrusion-color': accent, 'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-base': 0, 'fill-extrusion-opacity': .32 } });
    view.addLayer({ id: 'atlas-3d-line-glow', type: 'line', source: 'atlas-3d-results', filter: kind('line'),
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': accent, 'line-width': 9, 'line-blur': 7, 'line-opacity': .45 } });
    view.addLayer({ id: 'atlas-3d-lines', type: 'line', source: 'atlas-3d-results', filter: kind('line'),
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#c9fff2', 'line-width': 2 } });
    view.addLayer({ id: 'atlas-3d-halo', type: 'circle', source: 'atlas-3d-results', filter: kind('point'),
      paint: { 'circle-color': accent, 'circle-radius': 16, 'circle-blur': 1, 'circle-opacity': .5, 'circle-pitch-alignment': 'map' } });
    view.addLayer({ id: 'atlas-3d-pillars', type: 'fill-extrusion', source: 'atlas-3d-results', filter: kind('pillar'),
      paint: { 'fill-extrusion-color': accent, 'fill-extrusion-height': ['get', 'height'], 'fill-extrusion-base': 0, 'fill-extrusion-opacity': .88, 'fill-extrusion-vertical-gradient': true } });
    view.addLayer({ id: 'atlas-3d-points', type: 'circle', source: 'atlas-3d-results', filter: kind('point'),
      paint: { 'circle-color': '#effffb', 'circle-radius': 3.5, 'circle-stroke-color': accent, 'circle-stroke-width': 1.5, 'circle-pitch-alignment': 'viewport' } });
    refresh();
  }

  // The current 2D basemap carried into 3D: the OpenFreeMap vector style, or the visible raster tiles.
  function styleFor({ name, tiles }) {
    if (!tiles) return { style: vectorStyleUrl(name), name };
    const template = tileTemplate(tiles._url);
    if (!template) return { style: vectorStyleUrl('dark'), name: 'dark', note: 'This imagery could not be draped in 3D, so the dark map is shown instead.' };
    return {
      name,
      style: {
        version: 8,
        sources: {
          'atlas-3d-base': {
            type: 'raster',
            tiles: [template],
            tileSize: 256,
            maxzoom: Math.min(tiles.options.maxNativeZoom ?? tiles.options.maxZoom ?? 19, 19),
            attribution: tiles.options.attribution || ''
          }
        },
        layers: [
          { id: 'atlas-3d-background', type: 'background', paint: { 'background-color': '#0f1419' } },
          { id: 'atlas-3d-base', type: 'raster', source: 'atlas-3d-base', paint: { 'raster-fade-duration': 200 } }
        ]
      }
    };
  }

  function open() {
    if (!ui.root.hidden) return;
    ui.root.hidden = false;
    restoreInert = inertExcept(container, ui.root);
    toggle.setAttribute('aria-pressed', 'true');
    container.classList.add('terrain-3d-open');
    showStatus();
    if (!webglAvailable()) {
      ui.fallback.hidden = false;
      ui.loading.hidden = true;
      ui.root.classList.add('is-fallback');
      ui.close.focus();
      return;
    }
    ui.fallback.hidden = true;
    ui.root.classList.remove('is-fallback');
    ui.loading.hidden = false;
    ui.root.classList.remove('is-ready');

    const bounds = map.getBounds();
    openZoom = map.getZoom();
    const camera = cameraFromLeaflet({ south: bounds.getSouth(), west: bounds.getWest(), north: bounds.getNorth(), east: bounds.getEast(), zoom: openZoom });
    const base = styleFor(basemap());
    if (base.note) showStatus(base.note);
    try {
      view = new globalThis.maplibregl.Map({
        container: ui.stage,
        style: base.style,
        center: camera.center,
        zoom: camera.zoom,
        pitch: 0,
        bearing: 0,
        maxPitch: 85,
        attributionControl: false
      });
      view.addControl(new globalThis.maplibregl.AttributionControl({ compact: true }), 'top-right');
    } catch {
      view?.remove();
      view = null;
      ui.fallback.hidden = false;
      ui.loading.hidden = true;
      ui.root.classList.add('is-fallback');
      ui.close.focus();
      return;
    }
    const current = view;
    let styleReady = false;
    current.on('rotate', () => { ui.needle.style.transform = `rotate(${-current.getBearing()}deg)`; });
    for (const type of ['dragstart', 'rotatestart', 'pitchstart', 'zoomstart']) {
      current.on(type, event => { if (event.originalEvent) pausedUntil = performance.now() + 2500; });
    }
    current.on('error', event => {
      const source = event.sourceId ?? event.source?.id ?? '';
      if (source.startsWith('atlas-3d-dem') || source === 'atlas-3d-hillshade') showStatus('Terrain tiles are temporarily unavailable, so the ground may look flat.');
      else if (source === 'atlas-3d-base') showStatus('Basemap imagery is temporarily unavailable in 3D.');
      else if (!source && !styleReady) {
        ui.loading.hidden = true;
        showStatus('The 3D basemap could not load. Check the connection, or close and try again.');
      }
    });
    current.on('webglcontextlost', () => showStatus('The 3D view lost its graphics context. Close it and open it again.'));
    current.once('load', () => {
      if (view !== current) return;
      styleReady = true;
      try {
        addOverlays(base.name);
      } catch {
        showStatus('Terrain could not be added to this basemap.');
      }
      ui.loading.hidden = true;
      ui.root.classList.add('is-ready');
      // From flat to tilted: a slow camera swing, or an instant cut under reduced motion.
      const target = { pitch: defaultPitch, bearing: defaultBearing };
      if (reduced()) current.jumpTo(target);
      else current.easeTo({ ...target, duration: 1800, easing: t => 1 - (1 - t) ** 3 });
      syncOrbitButton();
    });
    ui.close.focus();
  }

  function close() {
    if (ui.root.hidden) return;
    cancelAnimationFrame(frame);
    frame = 0;
    view?.remove();
    view = null;
    ui.root.hidden = true;
    ui.root.classList.remove('is-ready', 'is-orbiting');
    toggle.setAttribute('aria-pressed', 'false');
    container.classList.remove('terrain-3d-open');
    restoreInert();
    restoreInert = () => {};
    // The 2D map was never moved, so it is still at the center and zoom it had when 3D opened.
    toggle.focus();
  }

  toggle.addEventListener('click', () => (ui.root.hidden ? open() : close()));
  ui.close.addEventListener('click', close);
  // Capture phase, so a map tool hidden under the overlay (measure clears on Escape) sees the key as handled.
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || ui.root.hidden || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    close();
  }, true);
  ui.slider.addEventListener('input', () => {
    exaggeration = clampExaggeration(ui.slider.value);
    ui.sliderValue.textContent = formatExaggeration(exaggeration);
    if (view?.getTerrain()) view.setTerrain({ source: 'atlas-3d-dem', exaggeration });
  });
  ui.slider.addEventListener('change', () => writeStorage(exaggerationKey, String(exaggeration)));
  ui.orbit.addEventListener('click', () => {
    orbitOn = !orbitOn;
    writeStorage(orbitKey, orbitOn ? 'on' : 'off');
    syncOrbitButton();
  });
  ui.compass.addEventListener('click', () => {
    if (!view) return;
    if (orbitOn) {
      orbitOn = false;
      writeStorage(orbitKey, 'off');
      syncOrbitButton();
    }
    view.easeTo({ bearing: 0, pitch: defaultPitch, duration: reduced() ? 0 : 600 });
  });
  motion?.addEventListener?.('change', syncOrbitButton);
  syncOrbitButton();

  return { refresh, open, close, get isOpen() { return !ui.root.hidden; } };
}
