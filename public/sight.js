import {
  computeViewshed, createTerrainSource, distanceBetween, lineOfSight, maxProfileDistance, terrainTileUrl, tileSize,
  validSightPoint, viewshedBounds, viewshedPixels, viewshedVisibility
} from './terrain.js';
import { createProxyReader, createSurfaceTileLoader, surfaceAttribution } from './surface.js';
import { casingStyle, mapToolColors, rgbaBytes } from './map-tool-colors.js';

const svgNamespace = 'http://www.w3.org/2000/svg';
const groundAttribution = 'Terrain: <a href="https://registry.opendata.aws/terrain-tiles/">AWS Terrain Tiles</a>';
// The sight line takes the theme's ok and blocked colors (map-tool-colors.js). The blocked part is also
// dashed, so the two read apart without color, and both sit on a halo casing for contrast on imagery.
export function sightLineStyle(kind, colors = mapToolColors) {
  return kind === 'blocked'
    ? { color: colors.blocked, weight: 3, opacity: .95, dashArray: '6 6', lineCap: 'butt', interactive: false }
    : { color: colors.ok, weight: 3, opacity: .95, interactive: false };
}

// Ground in view and out of view, for viewshedPixels. The alphas match Classic's original shading.
export function viewshedPalette(colors = mapToolColors) {
  return { visible: rgbaBytes(colors.ok, 118), hidden: rgbaBytes(colors.hidden, 128) };
}

// Words and sources for the two elevation models: bare ground, or the surface with buildings and trees.
export const sightModels = {
  ground: {
    attribution: groundAttribution,
    loading: 'Loading terrain…',
    profileLoading: 'Loading terrain profile…',
    failed: 'Terrain tiles could not be loaded. Check your connection and try again.',
    base: 'Ground',
    blockedBy: 'terrain',
    note: 'Bare-earth terrain from free AWS Terrain Tiles, with Earth curvature and refraction. Buildings and trees are not modeled.'
  },
  surface: {
    attribution: surfaceAttribution,
    loading: 'Loading surface heights…',
    profileLoading: 'Loading surface profile…',
    failed: 'Surface data could not be loaded. Check your connection and try again.',
    base: 'Surface',
    blockedBy: 'buildings, trees or terrain',
    note: 'Surface heights from the Copernicus DEM include buildings and trees, with Earth curvature and refraction. Its 30 m cells (90 m where 30 m isn\'t public) blur single buildings, so it suits skylines and tree lines more than one house. Eye and target heights start from the top of whatever is there, such as a roof or treetop. Each view downloads a few MB.'
  }
};

// Reads one Terrarium tile as RGBA pixels. The skyline panorama loads its tiles the same way.
export async function loadTerrainTile(zoom, x, y) {
  const response = await fetch(terrainTileUrl(zoom, x, y), { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Terrain tile returned HTTP ${response.status}.`);
  const bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(tileSize, tileSize) : Object.assign(document.createElement('canvas'), { width: tileSize, height: tileSize });
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  return context.getImageData(0, 0, tileSize, tileSize).data;
}

function formatDistance(meters) {
  return meters >= 1000 ? `${(meters / 1000).toLocaleString(undefined, { maximumFractionDigits: meters >= 10000 ? 1 : 2 })} km` : `${Math.round(meters)} m`;
}

function formatHeight(meters) {
  return `${Math.round(meters).toLocaleString()} m`;
}

function svg(tag, attributes = {}) {
  const node = document.createElementNS(svgNamespace, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  return node;
}

function profileChart(result, label) {
  const width = 300;
  const height = 128;
  const pad = { left: 38, right: 8, top: 10, bottom: 20 };
  const grounds = result.points.map(point => point.ground);
  const low = Math.min(...grounds);
  const high = Math.max(...grounds, result.eye, result.top);
  const span = Math.max(high - low, 10);
  const minimum = low - span * .08;
  const maximum = high + span * .12;
  const x = distance => pad.left + distance / result.total * (width - pad.left - pad.right);
  const y = elevation => pad.top + (maximum - elevation) / (maximum - minimum) * (height - pad.top - pad.bottom);
  const chart = svg('svg', { viewBox: `0 0 ${width} ${height}`, class: 'sight-chart', role: 'img', 'aria-label': label });
  const base = y(minimum);
  const outline = result.points.map(point => `${x(point.distance).toFixed(1)},${y(point.ground).toFixed(1)}`).join(' ');
  chart.append(
    svg('line', { x1: pad.left, y1: base, x2: width - pad.right, y2: base, class: 'sight-axis' }),
    svg('polygon', { points: `${pad.left},${base} ${outline} ${width - pad.right},${base}`, class: 'sight-ground' }),
    svg('line', {
      x1: x(0), y1: y(result.eye), x2: x(result.total), y2: y(result.top),
      class: result.visible ? 'sight-ray' : 'sight-ray blocked'
    }),
    svg('circle', { cx: x(0), cy: y(result.eye), r: 3.5, class: 'sight-dot' }),
    svg('circle', { cx: x(result.total), cy: y(result.top), r: 3.5, class: 'sight-dot target' })
  );
  if (result.blocker != null) {
    const point = result.points[result.blocker];
    chart.append(svg('circle', { cx: x(point.distance), cy: y(point.ground), r: 4, class: 'sight-blocker' }));
  }
  const text = (content, attributes) => {
    const node = svg('text', attributes);
    node.textContent = content;
    return node;
  };
  chart.append(
    text(formatHeight(maximum), { x: pad.left - 5, y: pad.top + 8, 'text-anchor': 'end' }),
    text(formatHeight(minimum), { x: pad.left - 5, y: base, 'text-anchor': 'end' }),
    text('0', { x: pad.left, y: height - 5, 'text-anchor': 'start' }),
    text(formatDistance(result.total), { x: width - pad.right, y: height - 5, 'text-anchor': 'end' })
  );
  return chart;
}

export function createSightTool({ map, toggle, panel, onChange = () => {} }) {
  const sources = { ground: createTerrainSource(loadTerrainTile) };
  let model = 'ground';
  const words = () => sightModels[model];
  // The surface source is made on first use, so nothing is fetched until someone picks it.
  const terrain = () => {
    sources[model] ??= createTerrainSource(createSurfaceTileLoader(createProxyReader()), { elevations: true });
    return sources[model];
  };
  const byName = name => panel.querySelector(`[data-sight="${name}"]`);
  const status = byName('status');
  const hint = byName('hint');
  const profilePanel = byName('profile');
  const note = byName('note');
  const markerIcon = kind => L.divIcon({ className: `sight-marker ${kind}`, iconSize: [18, 18], iconAnchor: [9, 9] });
  const layers = L.layerGroup();
  let active = false;
  let observer = null;
  let target = null;
  let observerMarker = null;
  let targetMarker = null;
  let overlay = null;
  let lines = [];
  let view = null;
  let viewGeneration = 0;
  let profileGeneration = 0;
  let resultSummary = '';
  let viewSummary = '';

  function settings() {
    const read = (name, label) => {
      const input = byName(name);
      const value = Number(input.value);
      if (input.value.trim() === '' || !Number.isFinite(value) || value < 0 || value > 1000) {
        throw new Error(`${label} must be between 0 and 1,000 meters.`);
      }
      return value;
    };
    return {
      observerHeight: read('eye', 'Eye height'),
      targetHeight: read('target', 'Target height'),
      radius: Number(byName('radius').value) * 1000
    };
  }

  function showStatus(message = '', error = false) {
    status.textContent = message;
    status.classList.toggle('error', error);
    status.hidden = !message;
  }

  function updateHint() {
    hint.textContent = !observer ? 'Click the map to place the observer.' :
      !target ? 'Click the map or a result to check whether it is in view. Drag the markers to move them.' :
        'Click to move the target. Drag either marker to move it.';
  }

  function renderSummary() {
    showStatus([viewSummary, resultSummary].filter(Boolean).join(' '));
  }

  function clearView() {
    viewGeneration++;
    if (overlay) layers.removeLayer(overlay);
    overlay = null;
    view = null;
    viewSummary = '';
    resultSummary = '';
  }

  function clearProfile() {
    profileGeneration++;
    for (const line of lines) layers.removeLayer(line.layer);
    lines = [];
    profilePanel.hidden = true;
    profilePanel.replaceChildren();
  }

  function marker(point, kind, title, moved) {
    const item = L.marker([point.lat, point.lon], { icon: markerIcon(kind), draggable: true, keyboard: true, title, alt: title, autoPan: true });
    item.on('dragend', () => {
      const { lat, lng } = item.getLatLng();
      moved({ lat, lon: lng });
    });
    layers.addLayer(item);
    return item;
  }

  function viewshedImage(grid, result) {
    const width = result.crop.x1 - result.crop.x0;
    const height = result.crop.y1 - result.crop.y0;
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    canvas.getContext('2d').putImageData(new ImageData(viewshedPixels(result, grid.width, viewshedPalette()), width, height), 0, 0);
    return canvas.toDataURL('image/png');
  }

  const partStyle = ({ kind, casing }) => (casing ? casingStyle(sightLineStyle(kind)) : sightLineStyle(kind));

  // A cased line: the halo underneath, then the line itself.
  function sightLine(latlngs, kind) {
    return [true, false].map(casing => ({ kind, casing, layer: L.polyline(latlngs, lineStyle(partStyle({ kind, casing }))) }));
  }

  async function runViewshed() {
    if (!observer) return;
    clearView();
    const generation = viewGeneration;
    let options;
    try {
      options = settings();
    } catch (error) {
      showStatus(error.message, true);
      onChange();
      return;
    }
    showStatus(words().loading);
    onChange();
    try {
      const grid = await terrain().grid(observer, options.radius);
      if (generation !== viewGeneration) return;
      const result = computeViewshed(grid, { observerX: grid.observerX, observerY: grid.observerY, ...options });
      overlay = L.imageOverlay(viewshedImage(grid, result), viewshedBounds(grid, result), {
        className: 'sight-overlay', interactive: false, attribution: words().attribution
      });
      layers.addLayer(overlay);
      overlay.bringToBack?.();
      view = { grid, result };
      const share = Math.round(result.visibleShare * 100);
      viewSummary = `${share}% of the ground within ${formatDistance(options.radius)} is in view (${(result.visibleArea / 1e6).toLocaleString(undefined, { maximumFractionDigits: 1 })} km²). ${words().base} ${formatHeight(result.ground)}, eye ${formatHeight(result.eye)}.`;
      renderSummary();
      onChange();
    } catch (error) {
      if (generation !== viewGeneration) return;
      showStatus(error.name === 'TimeoutError' || error instanceof TypeError ? words().failed : error.message, true);
      onChange();
    }
  }

  async function runProfile() {
    clearProfile();
    if (!observer || !target) return;
    const generation = profileGeneration;
    let options;
    try {
      options = settings();
    } catch (error) {
      showStatus(error.message, true);
      return;
    }
    profilePanel.hidden = false;
    profilePanel.append(Object.assign(document.createElement('p'), { className: 'sight-verdict', textContent: words().profileLoading }));
    try {
      const { samples } = await terrain().profile(observer, target);
      if (generation !== profileGeneration) return;
      const result = lineOfSight(samples, options);
      const verdict = document.createElement('p');
      verdict.className = `sight-verdict ${result.visible ? 'visible' : 'blocked'}`;
      const blocker = result.blocker == null ? null : result.points[result.blocker];
      const heading = result.visible ? 'Target in view' : `Target hidden by ${words().blockedBy}`;
      const detail = result.visible
        ? `${formatDistance(result.total)} away. The sight line clears the ${model === 'surface' ? 'surface' : 'terrain'} by ${formatHeight(result.clearance ?? 0)} at its closest point.`
        : `${formatDistance(result.total)} away. The view is blocked ${formatDistance(blocker.distance)} from the observer at ${formatHeight(samples[result.blocker].elevation)}. Only something taller than ${formatHeight(result.neededHeight)} at the target would show above it.`;
      verdict.append(Object.assign(document.createElement('strong'), { textContent: heading }), document.createTextNode(` ${detail}`));
      profilePanel.replaceChildren(verdict, profileChart(result, `${heading}. ${detail}`));
      const from = [observer.lat, observer.lon];
      const to = [target.lat, target.lon];
      if (blocker) {
        const t = blocker.distance / result.total;
        const middle = [observer.lat + (target.lat - observer.lat) * t, observer.lon + (target.lon - observer.lon) * t];
        lines = [...sightLine([from, middle], 'visible'), ...sightLine([middle, to], 'blocked')];
      } else {
        lines = sightLine([from, to], 'visible');
      }
      for (const line of lines) layers.addLayer(line.layer);
    } catch (error) {
      if (generation !== profileGeneration) return;
      const message = error.name === 'TimeoutError' || error instanceof TypeError ? words().failed : error.message;
      profilePanel.replaceChildren(Object.assign(document.createElement('p'), { className: 'sight-verdict error', textContent: message }));
    }
  }

  const lineStyle = style => ({ ...style, attribution: words().attribution });

  function setModel(next) {
    if (!sightModels[next] || next === model) return;
    model = next;
    note.textContent = words().note;
    if (!observer) return;
    runViewshed();
    runProfile();
  }

  function setObserver(point) {
    if (!validSightPoint(point)) {
      showStatus('Line of sight works between 84° north and south.', true);
      return;
    }
    observer = point;
    if (observerMarker) observerMarker.setLatLng([point.lat, point.lon]);
    else observerMarker = marker(point, 'observer', 'Observer', setObserver);
    updateHint();
    byName('clear').disabled = false;
    runViewshed();
    runProfile();
  }

  function setTarget(point) {
    if (!observer) return setObserver(point);
    if (!validSightPoint(point)) {
      showStatus('Line of sight works between 84° north and south.', true);
      return;
    }
    if (distanceBetween(observer, point) > maxProfileDistance) {
      showStatus('Place the target within 100 km of the observer.', true);
      return;
    }
    target = point;
    if (targetMarker) targetMarker.setLatLng([point.lat, point.lon]);
    else targetMarker = marker(point, 'target', 'Target', setTarget);
    updateHint();
    runProfile();
  }

  function clear() {
    clearView();
    clearProfile();
    layers.clearLayers();
    observer = null;
    target = null;
    observerMarker = null;
    targetMarker = null;
    byName('clear').disabled = true;
    showStatus();
    updateHint();
    onChange();
  }

  function setActive(next) {
    if (active === next) return;
    active = next;
    toggle.setAttribute('aria-pressed', String(active));
    panel.hidden = !active;
    map.getContainer().classList.toggle('sight-active', active);
    if (active) {
      layers.addTo(map);
      updateHint();
    } else {
      clear();
      map.removeLayer(layers);
    }
    onChange();
  }

  map.on('click', event => {
    if (!active) return;
    const point = { lat: event.latlng.lat, lon: event.latlng.lng };
    if (!observer) setObserver(point);
    else setTarget(point);
  });
  toggle.addEventListener('click', () => setActive(!active));
  byName('close').addEventListener('click', () => {
    setActive(false);
    toggle.focus();
  });
  byName('clear').addEventListener('click', clear);
  const center = () => {
    const { lat, lng } = map.getCenter();
    return { lat, lon: lng };
  };
  byName('observer-center').addEventListener('click', () => setObserver(center()));
  byName('target-center').addEventListener('click', () => setTarget(center()));
  for (const input of panel.querySelectorAll('[data-sight="model"] input')) {
    input.addEventListener('change', () => {
      if (input.checked) setModel(input.value);
    });
  }
  note.textContent = words().note;
  for (const name of ['eye', 'target', 'radius']) {
    byName(name).addEventListener('change', () => {
      runViewshed();
      runProfile();
    });
  }
  updateHint();

  // Redraws the sight line and the viewshed shading in the current theme's colors, without refetching.
  function retheme() {
    for (const line of lines) line.layer.setStyle(partStyle(line));
    if (overlay && view) overlay.setUrl(viewshedImage(view.grid, view.result));
  }

  return {
    get active() {
      return active;
    },
    close: () => setActive(false),
    setActive,
    retheme,
    hasViewshed: () => Boolean(view),
    // What hides a point in the current model, for popups and table titles.
    get blockedBy() {
      return words().blockedBy;
    },
    visibility: point => view ? viewshedVisibility(view.grid, view.result, point) : null,
    // Shows how many of the current results are in view.
    summarize(points) {
      if (!view) return;
      const checked = points.map(point => viewshedVisibility(view.grid, view.result, point)).filter(value => value != null);
      const seen = checked.filter(Boolean).length;
      resultSummary = checked.length
        ? `${seen.toLocaleString()} of ${checked.length.toLocaleString()} result${checked.length === 1 ? '' : 's'} within range ${seen === 1 ? 'is' : 'are'} in view.`
        : points.length ? 'No results are within range.' : '';
      renderSummary();
    }
  };
}
