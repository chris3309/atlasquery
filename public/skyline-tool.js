// The Skyline panorama tool: click the map to set a viewpoint, and a strip across the bottom of the map draws
// the 360° horizon the terrain makes there, with named peaks, the sun's path and an optional photo laid over
// it to line up. The math is in skyline.js; this file loads tiles and peaks and draws.

import { createTerrainSource, validSightPoint } from './terrain.js';
import { createProxyReader, createSurfaceTileLoader, surfaceAttribution } from './surface.js';
import { loadTerrainTile } from './sight.js';
import { compassPoint, formatClock, formatOffset, localDayStart, parseOffset, startingMoment, sunPosition } from './sun.js';
import {
  azimuthDelta, computeSkyline, createTileSampler, formatAzimuth, formatKm, horizonLines, labelPeaks, normalizeAzimuth,
  parseSkylineSettings, peakLimit, peakQuery, peaksFromOverpass, planSkyline, ridgeAt, skylineAt, skylineLimits, sunOverTerrain,
  sunPathSegments, sunTrack, visiblePeaks
} from './skyline.js';

// Fired on the map when a tool that places points with map clicks opens.
export const clickToolEvent = 'atlas:clicktool';

const svgNamespace = 'http://www.w3.org/2000/svg';
const groundAttribution = 'Terrain: <a href="https://registry.opendata.aws/terrain-tiles/">AWS Terrain Tiles</a>';
const peakAttribution = 'Peaks &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';
// Strip layout, in pixels: label rows on top, the plot, then the compass axis.
const layout = { height: 210, labelRow: 24, labelRows: 3, axis: 24 };
const plotTop = layout.labelRow * layout.labelRows + 6;
const plotBottom = layout.height - layout.axis;
const concurrency = 6;
// Decoded tiles kept for the next panorama (256 KB each), enough for a typical 40 to 100 km view.
const tileCache = 120;
let instance = 0;

function svg(tag, attributes = {}, text) {
  const node = document.createElementNS(svgNamespace, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  if (text != null) node.textContent = text;
  return node;
}

function formatMeters(meters) {
  return `${Math.round(meters).toLocaleString()} m`;
}

function typingTarget(target) {
  if (!(target instanceof Element)) return false;
  if (target.isContentEditable || target.closest('textarea, select, [contenteditable="true"]')) return true;
  return target.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'range', 'file'].includes(target.type);
}

// Tick spacing in degrees that keeps labels at least `minPixels` apart.
function tickStep(pxPerDegree, minPixels, steps) {
  return steps.find(step => step * pxPerDegree >= minPixels) ?? steps[steps.length - 1];
}

// A 35 mm equivalent focal length for a horizontal field of view, for the photo overlay's readout.
function focalLength(widthDegrees) {
  return 18 / Math.tan(widthDegrees * Math.PI / 360);
}

// Runs jobs `limit` at a time, reporting each finished one.
async function pool(items, limit, job) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await job(item);
    }
  });
  await Promise.all(workers);
}

export function createSkylineTool({
  map, toggle, panel, strip, container = map.getContainer().parentElement, request, onActivate = () => {},
  fly = point => map.flyTo([point.lat, point.lon], Math.max(map.getZoom(), 13)),
  markedPoint = () => null, selectedPoint = () => null, photo = () => null, timeMachineDay = () => null
}) {
  const id = `skyline-${++instance}`;
  const byName = name => panel.querySelector(`[data-skyline="${name}"]`);
  const inStrip = name => strip.querySelector(`[data-skyline="${name}"]`);
  const fields = {
    eye: byName('eye'), distance: byName('distance'), fov: byName('fov'), exaggeration: byName('exaggeration'),
    date: byName('date'), offset: byName('offset'), structures: byName('structures')
  };
  const status = byName('status');
  const hint = byName('hint');
  const progress = byName('progress');
  const photoFile = byName('photo-file');
  const photoClue = byName('photo-clue');
  const photoOpacity = byName('photo-opacity');
  const photoWidth = byName('photo-width');
  const photoWidthValue = byName('photo-width-value');
  const photoRemove = byName('photo-remove');
  const photoFields = byName('photo-fields');
  const chart = inStrip('svg');
  const readout = inStrip('readout');
  const sunLine = inStrip('sun');
  const stripTitle = inStrip('title');
  const sources = {};
  const layers = L.layerGroup();
  const peakLayer = L.layerGroup();
  const markerIcon = L.divIcon({ className: 'sight-marker observer skyline-marker', iconSize: [18, 18], iconAnchor: [9, 9] });
  let model = 'ground';
  let active = false;
  let viewpoint = null;
  let marker = null;
  let horizon = [];
  let hoverRay = null;
  let result = null;
  let sightings = [];
  let peakNote = '';
  let generation = 0;
  let controller = null;
  let sun = null;
  let overlay = null;
  const peakCache = new Map();
  const view = { center: 180, fov: 90, exaggeration: 1, top: 10, width: 800 };
  let frame = 0;
  let datesFilled = false;
  // A new viewpoint turns the strip to face its highest skyline; changing a setting keeps the view.
  let faceHighest = true;

  const terrain = () => {
    sources[model] ??= model === 'surface'
      ? createTerrainSource(createSurfaceTileLoader(createProxyReader()), { elevations: true, cacheSize: tileCache })
      : createTerrainSource(loadTerrainTile, { cacheSize: tileCache });
    return sources[model];
  };

  function showStatus(message = '', error = false) {
    status.textContent = message;
    status.classList.toggle('error', error);
    status.hidden = !message;
  }

  function showProgress(done, total) {
    progress.hidden = total == null;
    if (total == null) return;
    progress.max = Math.max(1, total);
    progress.value = done;
  }

  function updateHint() {
    hint.textContent = viewpoint
      ? 'Click the map or drag the marker to move the viewpoint. Drag the strip to turn; hover it to trace a ray.'
      : 'Click the map to set the viewpoint, or use the buttons below.';
  }

  function settings() {
    return parseSkylineSettings({
      eye: fields.eye.value, distance: fields.distance.value, fov: fields.fov.value,
      exaggeration: fields.exaggeration.value, model
    });
  }

  // ---- Running a panorama ----

  async function loadPeaks(point, distance, signal) {
    if (!request) return { peaks: null, note: 'Peak names are not available here.' };
    const text = peakQuery(point, distance, { structures: fields.structures.checked });
    let entry = peakCache.get(text);
    if (!entry) {
      const dLat = distance / 111320;
      const dLon = distance / (111320 * Math.max(0.05, Math.cos(point.lat * Math.PI / 180)));
      const bounds = [point.lat - dLat, point.lon - dLon, point.lat + dLat, point.lon + dLon];
      // Not tied to this run's signal: a run started meanwhile for the same spot reuses the answer.
      entry = request(text, { signal: AbortSignal.timeout(90000), bounds, onNote: note => { if (!signal.aborted) showStatus(note); } }).then(peaksFromOverpass);
      peakCache.set(text, entry);
      entry.catch(() => peakCache.delete(text));
      while (peakCache.size > 6) peakCache.delete(peakCache.keys().next().value);
    }
    try {
      const peaks = await entry;
      // Overpass stops at the cap in an arbitrary order, so a full answer may be missing some names.
      const note = peaks.length >= peakLimit
        ? `Overpass returned only the first ${peakLimit.toLocaleString()} named peaks, so some labels may be missing. A shorter distance gives a complete list.`
        : '';
      return { peaks, note };
    } catch (error) {
      if (signal.aborted) throw error;
      const reason = error?.message ? ` ${error.message}` : '';
      return { peaks: null, note: `Peak names could not be loaded from Overpass, so the skyline is drawn without labels.${reason}` };
    }
  }

  async function run() {
    if (!viewpoint) return;
    const current = ++generation;
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    let options;
    try {
      options = settings();
    } catch (error) {
      showStatus(error.message, true);
      return;
    }
    view.fov = options.fov;
    view.exaggeration = options.exaggeration;
    const point = { ...viewpoint };
    let plan;
    try {
      plan = planSkyline(point, options.maxDistance);
    } catch (error) {
      showStatus(error.message, true);
      return;
    }
    clearHorizon();
    strip.hidden = false;
    container.classList.add('skyline-open');
    stripTitle.textContent = 'Computing skyline…';
    const peaksPromise = loadPeaks(point, options.maxDistance, signal);
    const tiles = new Map();
    let done = 0;
    let failed = 0;
    const word = model === 'surface' ? 'surface' : 'terrain';
    const loading = () => `Loading ${word} tiles… ${done.toLocaleString()} of ${plan.tiles.length.toLocaleString()}`;
    showStatus(loading());
    showProgress(0, plan.tiles.length);
    try {
      await pool(plan.tiles, concurrency, async tile => {
        if (signal.aborted) return;
        try {
          tiles.set(`${tile.zoom}/${tile.x}/${tile.y}`, await terrain().tile(tile.zoom, tile.x, tile.y));
        } catch {
          failed++;
        }
        done++;
        if (current === generation) {
          showProgress(done, plan.tiles.length);
          showStatus(loading());
        }
      });
      if (current !== generation) return;
      if (failed > plan.tiles.length * 0.25) {
        throw new Error(model === 'surface' ? 'Surface data could not be loaded. Check your connection and try again.' : 'Terrain tiles could not be loaded. Check your connection and try again.');
      }
      showStatus('Casting rays…');
      // Let the status paint before the rays run.
      await new Promise(resolve => setTimeout(resolve, 0));
      if (current !== generation) return;
      const sample = createTileSampler(plan.bands, tiles);
      const skyline = computeSkyline(sample, { observer: point, eyeHeight: options.eyeHeight, maxDistance: options.maxDistance, detail: plan.detail });
      showStatus('Looking up peak names…');
      const { peaks, note } = await peaksPromise;
      if (current !== generation) return;
      result = { skyline, plan, options, failed };
      sightings = peaks ? visiblePeaks(skyline, peaks, { sample }) : [];
      peakNote = note;
      showProgress(null);
      drawHorizon();
      drawPeaksOnMap();
      if (faceHighest) {
        faceHighest = false;
        view.center = highestAzimuth(skyline);
      }
      fitVertical();
      updateSun();
      buildGeometry();
      render();
      summarize();
    } catch (error) {
      if (current !== generation || signal.aborted) return;
      showProgress(null);
      stripTitle.textContent = 'No skyline';
      showStatus(error.name === 'TimeoutError' || error instanceof TypeError ? 'Terrain tiles could not be loaded. Check your connection and try again.' : error.message, true);
    }
  }

  function highestAzimuth(skyline) {
    let highest = 0;
    for (let index = 1; index < skyline.count; index++) {
      if (skyline.angles[index] > skyline.angles[highest] || !Number.isFinite(skyline.angles[highest])) highest = index;
    }
    return highest * skyline.step;
  }

  function summarize() {
    if (!result) return;
    const { skyline, options, plan, failed } = result;
    const top = ridgeAt(skyline, highestAzimuth(skyline));
    const parts = [
      `${model === 'surface' ? 'Surface' : 'Ground'} ${formatMeters(skyline.ground)}, eye ${formatMeters(skyline.eye)}, out to ${formatKm(options.maxDistance)}.`,
      Number.isFinite(top.angle) ? `Highest skyline ${top.angle.toFixed(2)}° at ${formatAzimuth(top.azimuth)}, ${formatKm(top.distance)} away.` : '',
      sightings.length ? `${sightings.length.toLocaleString()} named ${sightings.length === 1 ? 'point' : 'points'} on the skyline.` : peakNote ? '' : 'No named peaks on the skyline.',
      `${plan.tiles.length.toLocaleString()} tiles${failed ? `, ${failed.toLocaleString()} missing` : ''}.`,
      options.shortened ? `Surface heights stop at ${formatKm(skylineLimits.surfaceMaxDistance)}.` : '',
      peakNote
    ];
    showStatus(parts.filter(Boolean).join(' '), Boolean(peakNote));
    stripTitle.textContent = `Skyline from ${formatPoint(skyline.observer)}`;
  }

  const formatPoint = ({ lat, lon }) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`;

  // ---- Map drawing ----

  function clearHorizon() {
    for (const line of horizon) layers.removeLayer(line);
    horizon = [];
    peakLayer.clearLayers();
    clearRay();
  }

  function attribution() {
    return [model === 'surface' ? surfaceAttribution : groundAttribution, sightings.length ? peakAttribution : ''].filter(Boolean).join(' · ');
  }

  function drawHorizon() {
    clearHorizon();
    if (!result) return;
    horizon = horizonLines(result.skyline).map(line => L.polyline(line.map(([lat, lon]) => [lat, mapLon(lon)]), {
      className: 'skyline-horizon', interactive: false, weight: 2, attribution: attribution()
    }));
    for (const line of horizon) layers.addLayer(line);
  }

  // Peak markers keep their clicks, so pointing at one doesn't move the viewpoint onto the summit.
  function drawPeaksOnMap() {
    peakLayer.clearLayers();
    for (const sighting of sightings) {
      const item = L.circleMarker([sighting.peak.lat, mapLon(sighting.peak.lon)], { className: 'skyline-peak', radius: 4, weight: 2, bubblingMouseEvents: false });
      item.bindTooltip(`${sighting.peak.name} · ${formatAzimuth(sighting.azimuth)}`, { direction: 'top', className: 'skyline-tip' });
      peakLayer.addLayer(item);
    }
  }

  function clearRay() {
    if (hoverRay) layers.removeLayer(hoverRay);
    hoverRay = null;
  }

  function showRay(ridge) {
    if (!viewpoint || !Number.isFinite(ridge.lat)) return clearRay();
    const latlngs = [[viewpoint.lat, viewpoint.mapLon], [ridge.lat, mapLon(ridge.lon)]];
    if (hoverRay) hoverRay.setLatLngs(latlngs);
    else {
      hoverRay = L.polyline(latlngs, { className: 'skyline-ray', interactive: false, weight: 2 });
      layers.addLayer(hoverRay);
    }
  }

  // ---- The strip ----

  const pxPerDegree = () => view.width / view.fov;
  const pxPerDegreeV = () => pxPerDegree() * view.exaggeration;
  const yFor = angle => plotTop + (view.top - angle) * pxPerDegreeV();
  const angleFor = y => view.top - (y - plotTop) / pxPerDegreeV();
  const left = () => view.center - view.fov / 2;
  // Screen x of an azimuth, on the copy of the circle nearest the view's center.
  const xFor = azimuth => (azimuthDelta(azimuth, view.center) + view.fov / 2) * pxPerDegree();
  const azimuthAt = x => normalizeAzimuth(left() + x / pxPerDegree());

  // Keeps the skyline in the window: its top near the top of the plot, with ground below it.
  function fitVertical() {
    if (!result) return;
    const { skyline } = result;
    const half = Math.min(180, view.fov / 2);
    let high = -Infinity;
    let low = Infinity;
    for (let offset = -half; offset <= half; offset += skyline.step) {
      const angle = skylineAt(skyline, view.center + offset);
      if (!Number.isFinite(angle)) continue;
      high = Math.max(high, angle);
      low = Math.min(low, angle);
    }
    if (!Number.isFinite(high)) {
      high = 1;
      low = -1;
    }
    const span = (plotBottom - plotTop) / pxPerDegreeV();
    const margin = Math.max(10 / pxPerDegreeV(), (span - (high - low)) * 0.3);
    view.top = high + Math.max(margin, 10 / pxPerDegreeV());
  }

  const defs = svg('defs');
  const clip = svg('clipPath', { id: `${id}-clip` });
  const clipRect = svg('rect', { x: 0, y: plotTop, width: 100, height: plotBottom - plotTop });
  clip.append(clipRect);
  defs.append(clip);
  const plot = svg('g', { 'clip-path': `url(#${id}-clip)` });
  const background = svg('rect', { class: 'skyline-sky', x: 0, y: plotTop, width: 100, height: plotBottom - plotTop });
  const world = svg('g', { class: 'skyline-world' });
  const horizonLine = svg('line', { class: 'skyline-level' });
  const photoLayer = svg('g', { class: 'skyline-photo-layer' });
  const peakMarks = svg('g', { class: 'skyline-peak-marks' });
  const sunHours = svg('g', { class: 'skyline-sun-hours' });
  const cursor = svg('g', { class: 'skyline-cursor', visibility: 'hidden' });
  const cursorLine = svg('line', { y1: plotTop, y2: plotBottom });
  const cursorDot = svg('circle', { r: 3.5 });
  cursor.append(cursorLine, cursorDot);
  plot.append(background, world, horizonLine, sunHours, photoLayer, peakMarks, cursor);
  const labelsLayer = svg('g', { class: 'skyline-labels' });
  const axis = svg('g', { class: 'skyline-axis' });
  const scale = svg('g', { class: 'skyline-scale' });
  const empty = svg('text', { class: 'skyline-empty', x: 16, y: (plotTop + plotBottom) / 2 });
  chart.append(defs, plot, labelsLayer, axis, scale, empty);

  // Silhouettes are drawn once per result in degrees (x azimuth, y angle) and moved with a transform; three
  // copies at -360°, 0° and 360° let the view wrap past north.
  function buildGeometry() {
    world.replaceChildren();
    if (!result) return;
    const { skyline } = result;
    let low = Infinity;
    for (const value of skyline.angles) if (Number.isFinite(value)) low = Math.min(low, value);
    const bottom = (Number.isFinite(low) ? low : 0) - 40;
    const geometry = svg('g', { id: `${id}-geometry` });
    const shapes = [{ angles: skyline.angles, distance: skyline.maxDistance }, ...[...skyline.layers].reverse()];
    shapes.forEach((shape, index) => {
      const points = [];
      for (let i = 0; i <= skyline.count; i++) {
        const angle = shape.angles[i % skyline.count];
        points.push(`${(i * skyline.step).toFixed(2)},${(-(Number.isFinite(angle) ? angle : bottom)).toFixed(3)}`);
      }
      const ridgePath = `M${points.join('L')}`;
      const fill = `${ridgePath}L360,${-bottom}L0,${-bottom}Z`;
      // Farther rings are lighter, like haze; the nearest is darkest.
      geometry.append(
        svg('path', { d: fill, class: `skyline-fill depth-${Math.min(6, shapes.length - 1 - index)} of-${shapes.length}`, 'data-distance': shape.distance }),
        svg('path', { d: ridgePath, class: index === 0 ? 'skyline-edge' : 'skyline-ridge', 'vector-effect': 'non-scaling-stroke' })
      );
    });
    defs.querySelector(`#${id}-geometry`)?.remove();
    defs.append(geometry);
    const copies = svg('g', { class: 'skyline-copies' });
    for (const offset of [-360, 0, 360]) copies.append(svg('use', { href: `#${id}-geometry`, x: offset }));
    const sunGroup = svg('g', { class: 'skyline-sun-path' });
    if (sun) {
      for (const segment of sun.segments) {
        const d = `M${segment.map(item => `${item.azimuth.toFixed(2)},${(-item.elevation).toFixed(3)}`).join('L')}`;
        for (const offset of [-360, 0, 360]) sunGroup.append(svg('path', { d, transform: `translate(${offset} 0)`, 'vector-effect': 'non-scaling-stroke' }));
      }
    }
    world.append(copies, sunGroup);
  }

  function render() {
    frame = 0;
    view.width = Math.max(200, chart.clientWidth || strip.clientWidth || 800);
    chart.setAttribute('viewBox', `0 0 ${view.width} ${layout.height}`);
    chart.setAttribute('height', layout.height);
    for (const rect of [clipRect, background]) rect.setAttribute('width', view.width);
    empty.textContent = result ? '' : viewpoint ? 'Loading…' : 'Click the map to set a viewpoint.';
    const k = pxPerDegree();
    const kv = pxPerDegreeV();
    world.setAttribute('transform', `translate(${(-left() * k).toFixed(2)} ${(plotTop + view.top * kv).toFixed(2)}) scale(${k.toFixed(5)} ${kv.toFixed(5)})`);
    const level = yFor(0);
    horizonLine.setAttribute('x1', 0);
    horizonLine.setAttribute('x2', view.width);
    horizonLine.setAttribute('y1', level);
    horizonLine.setAttribute('y2', level);
    renderAxis();
    renderScale();
    renderPeaks();
    renderSunHours();
    renderPhoto();
    chart.setAttribute('aria-label', `Skyline panorama facing ${formatAzimuth(view.center)}, ${view.fov}° wide. Arrow keys turn, plus and minus change the field of view.`);
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(render);
  }

  function renderAxis() {
    axis.replaceChildren(svg('line', { x1: 0, x2: view.width, y1: plotBottom, y2: plotBottom }));
    const k = pxPerDegree();
    const step = tickStep(k, 46, [1, 2, 5, 10, 15, 30, 45, 90]);
    const minor = tickStep(k, 8, [0.5, 1, 2, 5, 10, 15]);
    const start = Math.floor(left() / minor) * minor;
    for (let azimuth = start; azimuth <= left() + view.fov + minor / 2; azimuth += minor) {
      const x = (azimuth - left()) * k;
      if (x < -1 || x > view.width + 1) continue;
      const major = Math.abs(azimuth / step - Math.round(azimuth / step)) < 1e-6;
      const bearing = normalizeAzimuth(Math.round(azimuth * 100) / 100);
      const cardinal = Math.abs(bearing % 45) < 1e-6;
      axis.append(svg('line', { x1: x, x2: x, y1: plotBottom, y2: plotBottom + (major || cardinal ? 6 : 3), class: major ? 'major' : null }));
      if (cardinal) {
        axis.append(svg('text', { x, y: layout.height - 5, 'text-anchor': 'middle', class: bearing % 90 === 0 ? 'cardinal' : 'intercardinal' }, compassPoint(bearing)));
      } else if (major) {
        axis.append(svg('text', { x, y: layout.height - 5, 'text-anchor': 'middle' }, `${Math.round(bearing * 10) / 10}°`));
      }
    }
  }

  function renderScale() {
    scale.replaceChildren();
    if (!result) return;
    const kv = pxPerDegreeV();
    const step = tickStep(kv, 22, [0.5, 1, 2, 5, 10, 20]);
    const bottomAngle = angleFor(plotBottom);
    for (let angle = Math.ceil(bottomAngle / step) * step; angle <= view.top; angle += step) {
      const y = yFor(angle);
      if (y < plotTop + 8 || y > plotBottom - 2) continue;
      scale.append(svg('line', { x1: 0, x2: 5, y1: y, y2: y }), svg('text', { x: 7, y: y + 3.5 }, `${Math.round(angle * 10) / 10}°`));
    }
  }

  function renderPeaks() {
    peakMarks.replaceChildren();
    labelsLayer.replaceChildren();
    if (!result || !sightings.length) return;
    const placed = labelPeaks(sightings, { center: view.center, fov: view.fov, pxPerDegree: pxPerDegree(), rows: layout.labelRows });
    const labelled = new Set(placed.map(item => item.sighting));
    for (const sighting of sightings) {
      const x = xFor(sighting.azimuth);
      if (x < -4 || x > view.width + 4) continue;
      const y = yFor(sighting.angle);
      const mark = svg('path', { d: `M${x - 4},${y + 3}L${x},${y - 4}L${x + 4},${y + 3}Z`, class: labelled.has(sighting) ? 'skyline-peak-mark is-labelled' : 'skyline-peak-mark' });
      mark.append(svg('title', {}, `${sighting.peak.name} · ${formatMeters(sighting.elevation)} · ${formatKm(sighting.distance)} · ${formatAzimuth(sighting.azimuth)}`));
      peakMarks.append(mark);
    }
    for (const item of placed) {
      const { sighting } = item;
      const { x, anchor } = item;
      const rowTop = 3 + item.row * layout.labelRow;
      const y = yFor(sighting.angle);
      const group = svg('g', { class: 'skyline-label', role: 'button', tabindex: 0, 'aria-label': `${sighting.peak.name}, ${item.detail}, ${formatAzimuth(sighting.azimuth)}. Show on the map.` });
      group.append(
        svg('line', { x1: anchor, x2: anchor, y1: rowTop + layout.labelRow - 2, y2: Math.max(rowTop + layout.labelRow, y - 6), class: 'skyline-leader' }),
        svg('rect', { x: x - item.width / 2, y: rowTop, width: item.width, height: layout.labelRow - 2, rx: 3 }),
        svg('text', { x, y: rowTop + 10, 'text-anchor': 'middle', class: 'name' }, sighting.peak.name),
        svg('text', { x, y: rowTop + 20, 'text-anchor': 'middle', class: 'detail' }, item.detail)
      );
      const go = event => {
        event.stopPropagation();
        fly({ lat: sighting.peak.lat, lon: mapLon(sighting.peak.lon) }, sighting.peak.name);
      };
      group.addEventListener('click', go);
      group.addEventListener('pointerdown', event => event.stopPropagation());
      group.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          go(event);
        }
      });
      labelsLayer.append(group);
    }
  }

  function renderSunHours() {
    sunHours.replaceChildren();
    if (!sun || !result) return;
    for (const item of sun.track) {
      const minutes = Math.round((item.time - sun.dayStart) / 60000);
      if (minutes % 60 !== 0 || item.elevation < -2) continue;
      const x = xFor(item.azimuth);
      if (x < 0 || x > view.width) continue;
      const y = yFor(item.elevation);
      if (y < plotTop || y > plotBottom) continue;
      sunHours.append(svg('circle', { cx: x, cy: y, r: 3 }), svg('text', { x: x + 5, y: y - 4 }, formatClock(item.time, sun.offset).slice(0, 2)));
    }
  }

  // ---- The sun ----

  function fillDates() {
    if (datesFilled) return;
    datesFilled = true;
    const start = startingMoment(photo()?.metadata?.taken);
    fields.date.value = timeMachineDay() ?? start.day;
    fields.offset.value = formatOffset(start.offset);
  }

  function updateSun() {
    sun = null;
    sunLine.textContent = '';
    if (!result) return;
    const offset = parseOffset(fields.offset.value);
    const dayStart = offset == null ? null : localDayStart(fields.date.value, offset);
    if (dayStart == null) {
      sunLine.textContent = offset == null ? 'Enter the UTC offset as +HH:MM to draw the sun.' : 'Choose a date to draw the sun.';
      return;
    }
    const track = sunTrack(dayStart, result.skyline.observer, sunPosition, { stepMinutes: 5 });
    const crossing = sunOverTerrain(track, result.skyline);
    sun = { track, segments: sunPathSegments(track), offset, dayStart };
    const clock = time => formatClock(time, offset);
    const zone = `UTC${formatOffset(offset)}`;
    sunLine.textContent = crossing.always ? `Sun on ${fields.date.value}: above the terrain all day.`
      : crossing.never ? `Sun on ${fields.date.value}: hidden by terrain or below the horizon all day.`
        : `Sun on ${fields.date.value} (${zone}): clears the terrain ${crossing.appears != null ? clock(crossing.appears) : '—'}, drops behind it ${crossing.disappears != null ? clock(crossing.disappears) : '—'}.`;
  }

  function refreshSun() {
    updateSun();
    buildGeometry();
    render();
  }

  // ---- Photo overlay ----

  function setPhoto(url, ownUrl) {
    const image = new Image();
    image.onload = () => {
      removePhoto();
      const width = Math.min(60, view.fov);
      overlay = {
        url, ownUrl, ratio: image.naturalHeight / Math.max(1, image.naturalWidth), center: view.center, width,
        top: 0, opacity: Number(photoOpacity.value) / 100
      };
      overlay.top = (result ? skylineAt(result.skyline, view.center) : 0) + photoHeight() / 2;
      photoWidth.value = String(width);
      photoFields.hidden = false;
      photoRemove.disabled = false;
      updatePhotoReadout();
      render();
    };
    image.onerror = () => {
      if (ownUrl) URL.revokeObjectURL(url);
      showStatus('That photo could not be opened in this browser.', true);
    };
    image.src = url;
  }

  // The photo's height in degrees for its width, as a rectilinear (non-fisheye) lens would see it.
  function photoHeight() {
    const half = Math.min(75, overlay.width / 2) * Math.PI / 180;
    return 2 * Math.atan(Math.tan(half) * overlay.ratio) * 180 / Math.PI;
  }

  function removePhoto() {
    if (overlay?.ownUrl) URL.revokeObjectURL(overlay.url);
    overlay = null;
    photoFields.hidden = true;
    photoRemove.disabled = true;
    photoLayer.replaceChildren();
  }

  function updatePhotoReadout() {
    if (!overlay) return;
    photoWidthValue.textContent = `${overlay.width.toFixed(1)}° (about ${Math.round(focalLength(overlay.width))} mm on full frame)`;
  }

  let photoImage = null;
  function renderPhoto() {
    if (!overlay) {
      photoLayer.replaceChildren();
      photoImage = null;
      return;
    }
    if (!photoImage || photoImage.getAttribute('href') !== overlay.url) {
      photoImage = svg('image', { href: overlay.url, preserveAspectRatio: 'none', class: 'skyline-photo', tabindex: 0, role: 'img', 'aria-label': 'Photo overlay. Drag to move it, use the arrow keys to nudge it and plus or minus to resize it.' });
      photoImage.addEventListener('pointerdown', startPhotoDrag);
      photoImage.addEventListener('wheel', wheelPhoto, { passive: false });
      photoImage.addEventListener('keydown', nudgePhoto);
      photoLayer.replaceChildren(photoImage);
    }
    const width = overlay.width * pxPerDegree();
    const height = photoHeight() * pxPerDegreeV();
    photoImage.setAttribute('x', xFor(overlay.center) - width / 2);
    photoImage.setAttribute('y', yFor(overlay.top));
    photoImage.setAttribute('width', width);
    photoImage.setAttribute('height', height);
    photoImage.setAttribute('opacity', overlay.opacity);
  }

  function resizePhoto(width) {
    if (!overlay) return;
    const middle = overlay.top - photoHeight() / 2;
    overlay.width = Math.max(2, Math.min(150, width));
    overlay.top = middle + photoHeight() / 2;
    photoWidth.value = String(Math.round(overlay.width * 2) / 2);
    updatePhotoReadout();
    schedule();
  }

  function startPhotoDrag(event) {
    event.stopPropagation();
    if (!overlay || event.button > 0) return;
    const start = { x: event.clientX, y: event.clientY, center: overlay.center, top: overlay.top };
    photoImage.setPointerCapture?.(event.pointerId);
    const move = moved => {
      overlay.center = normalizeAzimuth(start.center + (moved.clientX - start.x) / pxPerDegree());
      overlay.top = start.top - (moved.clientY - start.y) / pxPerDegreeV();
      schedule();
    };
    const end = () => {
      photoImage.removeEventListener('pointermove', move);
      photoImage.removeEventListener('pointerup', end);
      photoImage.removeEventListener('pointercancel', end);
    };
    photoImage.addEventListener('pointermove', move);
    photoImage.addEventListener('pointerup', end);
    photoImage.addEventListener('pointercancel', end);
  }

  function wheelPhoto(event) {
    if (!overlay) return;
    event.preventDefault();
    resizePhoto(overlay.width * (event.deltaY < 0 ? 1.04 : 1 / 1.04));
  }

  function nudgePhoto(event) {
    if (!overlay) return;
    const amount = event.shiftKey ? 1 : 0.1;
    const moves = { ArrowLeft: [-amount, 0], ArrowRight: [amount, 0], ArrowUp: [0, amount], ArrowDown: [0, -amount] };
    if (moves[event.key]) {
      overlay.center = normalizeAzimuth(overlay.center + moves[event.key][0]);
      overlay.top += moves[event.key][1];
      schedule();
    } else if (event.key === '+' || event.key === '=') resizePhoto(overlay.width * 1.02);
    else if (event.key === '-') resizePhoto(overlay.width / 1.02);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  // ---- Strip interaction ----

  let drag = null;
  chart.addEventListener('pointerdown', event => {
    if (event.button > 0) return;
    drag = { x: event.clientX, center: view.center, moved: false };
    chart.setPointerCapture?.(event.pointerId);
  });
  chart.addEventListener('pointermove', event => {
    const box = chart.getBoundingClientRect();
    const x = (event.clientX - box.left) * view.width / Math.max(1, box.width);
    const y = (event.clientY - box.top) * layout.height / Math.max(1, box.height);
    if (drag) {
      const dx = event.clientX - drag.x;
      if (Math.abs(dx) > 3) drag.moved = true;
      if (drag.moved) {
        view.center = normalizeAzimuth(drag.center - dx * view.width / Math.max(1, box.width) / pxPerDegree());
        schedule();
      }
    }
    hover(x, y);
  });
  const endDrag = () => {
    if (drag?.moved) {
      fitVertical();
      schedule();
    }
    drag = null;
  };
  chart.addEventListener('pointerup', endDrag);
  chart.addEventListener('pointercancel', endDrag);
  chart.addEventListener('pointerleave', () => {
    if (drag) return;
    cursor.setAttribute('visibility', 'hidden');
    readout.textContent = '';
    clearRay();
  });
  chart.addEventListener('keydown', event => {
    const turns = { ArrowLeft: -1, ArrowRight: 1 };
    if (turns[event.key]) {
      view.center = normalizeAzimuth(view.center + turns[event.key] * (event.shiftKey ? 10 : 1));
      fitVertical();
      schedule();
      describeCenter();
    } else if (event.key === '+' || event.key === '=' || event.key === '-') {
      const index = [...fields.fov.options].findIndex(option => option.selected);
      const next = Math.max(0, Math.min(fields.fov.options.length - 1, index + (event.key === '-' ? 1 : -1)));
      fields.fov.selectedIndex = next;
      changeView();
    } else return;
    event.preventDefault();
  });

  function hover(x, y) {
    if (!result) return;
    const azimuth = azimuthAt(x);
    const ridge = ridgeAt(result.skyline, azimuth);
    const angle = skylineAt(result.skyline, azimuth);
    cursor.setAttribute('visibility', 'visible');
    cursorLine.setAttribute('x1', x);
    cursorLine.setAttribute('x2', x);
    cursorDot.setAttribute('cx', x);
    cursorDot.setAttribute('cy', Number.isFinite(angle) ? yFor(angle) : -10);
    const pointer = y >= plotTop && y <= plotBottom ? ` · pointer ${angleFor(y).toFixed(2)}°` : '';
    readout.textContent = Number.isFinite(angle)
      ? `${formatAzimuth(azimuth)} · skyline ${angle.toFixed(2)}° · ridge ${formatKm(ridge.distance)} away at ${formatMeters(ridge.elevation)}${pointer}`
      : `${formatAzimuth(azimuth)} · no terrain data`;
    showRay(ridge);
  }

  function describeCenter() {
    if (!result) return;
    const ridge = ridgeAt(result.skyline, view.center);
    readout.textContent = `Facing ${formatAzimuth(view.center)} · skyline ${Number.isFinite(ridge.angle) ? `${ridge.angle.toFixed(2)}°, ridge ${formatKm(ridge.distance)} away` : 'unknown'}`;
    showRay(ridge);
  }

  function changeView() {
    try {
      const options = settings();
      view.fov = options.fov;
      view.exaggeration = options.exaggeration;
    } catch (error) {
      showStatus(error.message, true);
      return;
    }
    fitVertical();
    render();
  }

  // ---- Viewpoint and lifecycle ----

  // A longitude as drawn on the map: the copy nearest the viewpoint as it was clicked.
  function mapLon(lon) {
    if (!viewpoint) return lon;
    return viewpoint.mapLon + ((((lon - viewpoint.lon) % 360) + 540) % 360) - 180;
  }

  function setViewpoint(next) {
    if (!validSightPoint(next)) {
      showStatus(`Skyline panoramas work between 84° north and south.`, true);
      return;
    }
    // The terrain math uses the longitude wrapped to -180..180; the map drawing stays on the copy of the
    // world that was clicked, so a viewpoint set after panning past the date line stays in view.
    viewpoint = { lat: next.lat, lon: ((((next.lon + 180) % 360) + 360) % 360) - 180, mapLon: next.lon };
    if (marker) marker.setLatLng([viewpoint.lat, viewpoint.mapLon]);
    else {
      marker = L.marker([viewpoint.lat, viewpoint.mapLon], { icon: markerIcon, draggable: true, keyboard: true, title: 'Skyline viewpoint', alt: 'Skyline viewpoint', autoPan: true });
      marker.on('dragend', () => {
        const { lat, lng } = marker.getLatLng();
        setViewpoint({ lat, lon: lng });
      });
      layers.addLayer(marker);
    }
    byName('clear').disabled = false;
    result = null;
    sightings = [];
    faceHighest = true;
    updateHint();
    render();
    run();
  }

  function clear() {
    generation++;
    controller?.abort();
    controller = null;
    clearHorizon();
    layers.clearLayers();
    marker = null;
    viewpoint = null;
    result = null;
    sightings = [];
    sun = null;
    buildGeometry();
    byName('clear').disabled = true;
    strip.hidden = true;
    container.classList.remove('skyline-open');
    showProgress(null);
    showStatus();
    updateHint();
  }

  function setActive(next) {
    if (active === next) return;
    active = next;
    toggle.setAttribute('aria-pressed', String(active));
    panel.hidden = !active;
    map.getContainer().classList.toggle('skyline-active', active);
    if (active) {
      onActivate();
      // Tells the other tools that place points with map clicks that this one opened (see below).
      map.fire(clickToolEvent, { tool: 'skyline' });
      fillDates();
      layers.addTo(map);
      peakLayer.addTo(map);
      updateHint();
      photoClue.hidden = !photo()?.previewUrl;
      fields.eye.focus({ preventScroll: true });
    } else {
      clear();
      removePhoto();
      map.removeLayer(layers);
      map.removeLayer(peakLayer);
    }
  }

  map.on('click', event => {
    if (!active) return;
    setViewpoint({ lat: event.latlng.lat, lon: event.latlng.lng });
  });
  // Another tool that places points with map clicks opened, so this one closes and a click never moves two.
  // The range rings and skyline tools close each other this way, since neither knows the other in app.js.
  map.on(clickToolEvent, event => {
    if (event.tool !== 'skyline') setActive(false);
  });
  toggle.addEventListener('click', () => setActive(!active));
  byName('close').addEventListener('click', () => {
    setActive(false);
    toggle.focus();
  });
  byName('clear').addEventListener('click', clear);
  byName('center').addEventListener('click', () => {
    const { lat, lng } = map.getCenter();
    setViewpoint({ lat, lon: lng });
  });
  byName('marked').addEventListener('click', () => {
    const pin = markedPoint();
    if (pin) setViewpoint({ lat: pin.lat, lon: pin.lng ?? pin.lon });
    else showStatus('Right-click the map to mark a point first.', true);
  });
  byName('selected').addEventListener('click', () => {
    const chosen = selectedPoint();
    if (chosen) setViewpoint(chosen);
    else showStatus('Select a result in the table or on the map first.', true);
  });
  for (const input of panel.querySelectorAll('[data-skyline="model"] input')) {
    input.addEventListener('change', () => {
      if (!input.checked || input.value === model) return;
      model = input.value === 'surface' ? 'surface' : 'ground';
      run();
    });
  }
  for (const name of ['eye', 'distance', 'structures']) fields[name].addEventListener('change', run);
  for (const name of ['fov', 'exaggeration']) fields[name].addEventListener('change', changeView);
  for (const name of ['date', 'offset']) fields[name].addEventListener('change', refreshSun);
  photoFile.addEventListener('change', () => {
    const file = photoFile.files?.[0];
    photoFile.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showStatus('Choose an image file.', true);
      return;
    }
    // The photo stays in this browser: it is read from a local object URL and never sent anywhere.
    setPhoto(URL.createObjectURL(file), true);
  });
  photoClue.addEventListener('click', async () => {
    const url = photo()?.previewUrl;
    if (!url) return;
    try {
      const blob = await (await fetch(url)).blob();
      setPhoto(URL.createObjectURL(blob), true);
    } catch {
      setPhoto(url, false);
    }
  });
  photoOpacity.addEventListener('input', () => {
    if (!overlay) return;
    overlay.opacity = Number(photoOpacity.value) / 100;
    schedule();
  });
  photoWidth.addEventListener('input', () => resizePhoto(Number(photoWidth.value)));
  photoRemove.addEventListener('click', () => {
    removePhoto();
    render();
  });
  // Escape closes the panorama unless something else used the key first: a dialog, a menu or a field.
  document.addEventListener('keydown', event => {
    if (!active || event.key !== 'Escape' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (typingTarget(event.target) || document.querySelector('dialog[open]') || event.target.closest?.('details[open]')) return;
    event.preventDefault();
    const returnFocus = panel.contains(document.activeElement) || strip.contains(document.activeElement);
    setActive(false);
    if (returnFocus) toggle.focus();
  });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if (!strip.hidden) schedule(); }).observe(strip);
  updateHint();
  render();

  return {
    get active() {
      return active;
    },
    close: () => setActive(false),
    setActive,
    setViewpoint,
    get result() {
      return result;
    }
  };
}
