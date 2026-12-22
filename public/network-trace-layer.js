// Map and panel wiring for the network tracer. The breadth-first stepping, queries and station checks
// live in network-trace.js; this file draws the trace as a glowing line under the result pins, in the
// theme's trace colors (map-tool-colors.js; violet in Classic),
// marks the stations it reaches, and keeps the panel's progress, findings and buttons up to date.
// OpenStreetMap text only ever reaches the page through textContent.
import {
  canContinue, createTrace, defaultFilters, filterChoices, formatVoltage, progressText, runTrace, setThroughStations,
  stepBudget, stopText, traceBounds, traceFurther, traceGeoJSON, traceKinds, traceSeed, traceSummary
} from './network-trace.js';
import { formatLength } from './measure.js';
import { glowRenderer } from './pin-layer.js';
import { mapToolColors, rgbaString } from './map-tool-colors.js';

// The current theme's trace colors.
export const traceColors = Object.freeze({
  get glow() { return mapToolColors.trace; },
  get core() { return mapToolColors.traceCore; },
  get fresh() { return mapToolColors.traceFresh; }
});
const unitsKey = 'atlas-query-measure-units';
const paneName = 'atlas-trace';
const listLimit = 12;

// The halo is the wide glowing stroke under the thin core; the halo is always wider than 4 px and
// the core narrower, which is how a drawn layer is told apart when it is restyled.
const haloStyle = () => ({ color: traceColors.glow, weight: 6, opacity: 0.3, glow: 14, glowColor: rgbaString(traceColors.glow, 0.85), lineCap: 'round', lineJoin: 'round', interactive: false });
const coreStyle = () => ({ color: traceColors.core, weight: 1.8, opacity: 0.95, glow: 6, glowColor: rgbaString(traceColors.glow, 0.95), lineCap: 'round', lineJoin: 'round', interactive: false });
// The newest step is drawn brighter until the next one arrives, so the trace visibly grows.
const freshHalo = () => ({ ...haloStyle(), weight: 8, opacity: 0.45, glow: 20 });
const freshCore = () => ({ ...coreStyle(), color: traceColors.fresh, weight: 2.4, opacity: 1 });
const settledStyle = layer => (layer.options.weight > 4 ? haloStyle() : coreStyle());

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function readUnits() {
  try {
    return localStorage.getItem(unitsKey) === 'imperial' ? 'imperial' : 'metric';
  } catch {
    return 'metric';
  }
}

function typingTarget(target) {
  if (!(target instanceof Element)) return false;
  if (target.isContentEditable || target.closest('textarea, select, [contenteditable="true"]')) return true;
  return target.tagName === 'INPUT' && !['checkbox', 'radio', 'button'].includes(target.type);
}

const roleNames = { line: 'line', station: 'station', support: 'support' };

function seedDescription(seed) {
  const key = traceKinds[seed.kind].key;
  const name = seed.name || `Unnamed ${roleNames[seed.role]}`;
  return `From ${name} (${key}=${seed.tags[key]}) · ${seed.type} ${seed.id}`;
}

function stationLabel(station) {
  const tags = station.tags ?? {};
  const kind = tags.power || tags.railway || 'station';
  const parts = [station.start ? `start · ${kind}` : kind];
  if (tags.voltage) parts.push(formatVoltage(tags.voltage));
  if (tags.operator) parts.push(tags.operator);
  return parts.join(' · ');
}

// Plain-language message for a failed step. The traced ways stay on the map either way.
export function traceErrorText(error) {
  const kept = 'What was traced is kept; select Trace further to try the step again.';
  if (error?.name === 'TimeoutError') return `Overpass took too long to answer this step. ${kept}`;
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) return `Could not reach Overpass. Check your connection. ${kept}`;
  const message = String(error?.message ?? 'The step failed.');
  return /What was traced is kept/.test(message) ? message : `${message} ${kept}`;
}

// `pause` is the wait between steps, which keeps the trace gentle on public Overpass servers.
export function createNetworkTracer({ map, panel, request, pause = 500, fly = target => map.fitBounds(target.bounds ?? L.latLng(target.center).toBounds(400)), notify = () => {} }) {
  const byName = name => panel.querySelector(`[data-trace="${name}"]`);
  const ui = {
    title: byName('title'), source: byName('source'), bar: byName('bar'), status: byName('status'), error: byName('error'),
    stats: byName('stats'), found: byName('found'), stations: byName('stations'), filters: byName('filters'), through: byName('through'),
    stop: byName('stop'), further: byName('further'), fit: byName('fit'), export: byName('export'), clear: byName('clear'), close: byName('close')
  };
  const pane = map.createPane(paneName);
  // Under the result shapes (395) and pins (396), so results stay on top and clickable; above fires and heat.
  pane.style.zIndex = '394';
  pane.style.pointerEvents = 'none';
  const renderer = glowRenderer({ pane: paneName });
  const lines = L.layerGroup();
  const markers = L.layerGroup();
  let seed = null;
  let trace = null;
  let controller = null;
  let run = 0;
  let fresh = [];
  let drawn = [];
  let errorText = '';
  let statusText = '';
  let fitted = false;
  let origin = null;

  function drawWays(ways) {
    for (const layer of fresh) layer.setStyle(settledStyle(layer));
    fresh = [];
    if (!ways.length) return;
    const latlngs = ways.map(way => way.geometry.map(point => [point.lat, point.lon]));
    const halo = L.polyline(latlngs, { ...freshHalo(), renderer });
    const core = L.polyline(latlngs, { ...freshCore(), renderer });
    lines.addLayer(halo).addLayer(core);
    fresh = [halo, core];
    drawn.push(halo, core);
  }

  function drawStations(stations) {
    for (const station of stations) {
      if (!station.point) continue;
      const icon = L.divIcon({ className: `trace-station${station.start ? ' is-start' : ''}`, iconSize: [14, 14] });
      const marker = L.marker([station.point.lat, station.point.lon], { icon, keyboard: false, riseOnHover: true });
      const tip = element('span', null);
      tip.append(element('strong', null, station.name || `Unnamed ${station.tags.power || station.tags.railway || 'station'}`), element('span', null, stationLabel(station)));
      marker.bindTooltip(tip, { direction: 'top', offset: [0, -8], className: 'trace-tip' });
      markers.addLayer(marker);
    }
  }

  function stat(label, value) {
    const row = element('div');
    row.append(element('dt', null, label), element('dd', null, value));
    return row;
  }

  function chips(label, entries, format = value => value) {
    if (!entries.length) return null;
    const row = element('div', 'trace-chips');
    row.append(element('span', 'trace-chips-label', label));
    for (const { value, count } of entries.slice(0, 6)) row.append(element('span', 'trace-chip', `${format(value)} ×${count.toLocaleString()}`));
    if (entries.length > 6) row.append(element('span', 'trace-chip muted', `+${entries.length - 6} more`));
    return row;
  }

  function renderFound(summary, units) {
    const definition = traceKinds[trace.kind];
    ui.stats.replaceChildren(
      stat('Ways', summary.ways.toLocaleString()),
      stat('Length', formatLength(summary.length, units)),
      stat(definition.stations === 'railway' ? 'Stations' : 'Stations reached', definition.stations ? summary.stations.length.toLocaleString() : '—'),
      stat('Requests', trace.requests.toLocaleString())
    );
    const rows = [
      chips('Types', summary.types),
      chips('Voltages', summary.voltages, formatVoltage),
      chips('Operators', summary.operators),
      chips('Names', summary.names)
    ].filter(Boolean);
    ui.found.replaceChildren(...rows);
    ui.found.hidden = !rows.length;
    const items = summary.stations.slice(0, listLimit).map(station => {
      const item = element('li');
      const button = element('button', 'trace-station-link', station.name || `Unnamed ${station.tags.power || station.tags.railway || 'station'}`);
      button.type = 'button';
      button.title = 'Show on the map';
      button.addEventListener('click', () => fly({ center: [station.point.lat, station.point.lon], zoom: Math.max(map.getZoom(), 16) }, { label: station.name || 'Station' }));
      item.append(button, element('span', 'trace-station-meta', stationLabel(station)));
      return item;
    });
    if (summary.stations.length > listLimit) items.push(element('li', 'trace-more', `and ${(summary.stations.length - listLimit).toLocaleString()} more (in the export)`));
    ui.stations.replaceChildren(...items);
    ui.stations.hidden = !items.length;
  }

  function render() {
    if (!trace) return;
    const units = readUnits();
    const running = Boolean(controller);
    const summary = traceSummary(trace);
    ui.title.textContent = `${traceKinds[trace.kind].label} trace`;
    ui.source.textContent = seedDescription(seed);
    ui.bar.style.setProperty('--progress', String(Math.min(1, trace.step / stepBudget(trace))));
    ui.bar.classList.toggle('is-running', running);
    ui.status.textContent = running ? (statusText || progressText(trace, units)) : `${progressText(trace, units)}. ${stopText(trace, units)}`.trim();
    ui.error.textContent = errorText;
    ui.error.hidden = !errorText;
    renderFound(summary, units);
    ui.stop.disabled = !running;
    ui.further.disabled = running || !canContinue(trace);
    ui.fit.disabled = ui.export.disabled = !trace.ways.size && !trace.stations.size;
    for (const input of ui.filters.querySelectorAll('input')) input.disabled = running;
    ui.through.disabled = running;
  }

  function renderFilters() {
    const choices = filterChoices(seed);
    const on = new Set(defaultFilters[seed.kind] ?? []);
    const rows = choices.map(choice => {
      const label = element('label', 'trace-filter');
      const input = element('input');
      input.type = 'checkbox';
      input.dataset.key = choice.key;
      input.checked = on.has(choice.key);
      input.addEventListener('change', restart);
      label.append(input, element('span', null, `${choice.label}: `), element('strong', null, choice.shown));
      return label;
    });
    const legend = element('legend', null, 'Follow only');
    ui.filters.replaceChildren(legend, ...rows);
    ui.filters.hidden = !rows.length;
    const power = seed.kind === 'power';
    ui.through.closest('label').hidden = !power;
    ui.through.checked = false;
  }

  function chosenFilters() {
    const filters = {};
    for (const choice of filterChoices(seed)) {
      if (ui.filters.querySelector(`input[data-key="${choice.key}"]`)?.checked) filters[choice.key] = choice.value;
    }
    return filters;
  }

  function resetLayers() {
    lines.clearLayers();
    markers.clearLayers();
    fresh = [];
    drawn = [];
  }

  async function go() {
    const id = ++run;
    const active = new AbortController();
    controller = active;
    errorText = '';
    statusText = '';
    render();
    try {
      await runTrace(trace, {
        request: (query, { signal, bounds }) => request(query, { signal, bounds, onNote: note => {
          if (id !== run) return;
          statusText = note;
          render();
        } }),
        signal: active.signal,
        pause,
        onStep: ({ phase, result }) => {
          if (id !== run) return;
          if (phase === 'request') {
            statusText = trace.needsGeometry ? 'Fetching the station outline…' : `Requesting step ${trace.step + 1} of ${stepBudget(trace)}…`;
          } else {
            statusText = '';
            drawWays(result.added);
            drawStations(result.stations);
            if (!fitted && trace.ways.size) {
              fitted = true;
              const [south, west, north, east] = traceBounds(trace);
              const bounds = L.latLngBounds([south, west], [north, east]);
              if (!map.getBounds().contains(bounds)) fly({ bounds: bounds.pad(0.15), maxZoom: 16 }, { label: 'Network trace' });
            }
          }
          render();
        }
      });
    } catch (error) {
      if (id !== run) return;
      if (active.signal.aborted || error?.name === 'AbortError') {
        trace.stopReason = 'stopped';
      } else {
        trace.stopReason = 'error';
        errorText = traceErrorText(error);
      }
    } finally {
      if (id === run) {
        controller = null;
        statusText = '';
        for (const layer of fresh) layer.setStyle(settledStyle(layer));
        fresh = [];
        render();
      }
    }
  }

  function begin() {
    controller?.abort();
    resetLayers();
    fitted = false;
    trace = createTrace(seed, { filters: chosenFilters(), throughStations: ui.through.checked, origin });
    drawStations([...trace.stations.values()]);
    panel.hidden = false;
    if (!map.hasLayer(lines)) lines.addTo(map);
    if (!map.hasLayer(markers)) markers.addTo(map);
    go();
  }

  function restart() {
    if (seed) begin();
  }

  // `location` is the result's [lat, lon], which picks the Overpass server for the first step.
  function start(item, location = null) {
    const next = traceSeed(item);
    if (!next) {
      notify('This result is not part of a network the tracer can follow.');
      return false;
    }
    seed = next;
    origin = location;
    renderFilters();
    begin();
    return true;
  }

  function stop() {
    controller?.abort();
  }

  function further() {
    if (!trace || controller || !traceFurther(trace)) return;
    go();
  }

  function fit() {
    const bounds = trace && traceBounds(trace);
    if (!bounds) return;
    const [south, west, north, east] = bounds;
    fly({ bounds: L.latLngBounds([south, west], [north, east]).pad(0.1), maxZoom: 16 }, { label: 'Network trace' });
  }

  function exportTrace() {
    if (!trace) return;
    const data = traceGeoJSON(trace);
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/geo+json' }));
    const link = element('a');
    link.href = url;
    link.download = `atlas-query-${trace.kind}-trace.geojson`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify(`Exported ${trace.ways.size.toLocaleString()} traced ways and ${trace.stations.size.toLocaleString()} stations`);
  }

  function clear() {
    run++;
    controller?.abort();
    controller = null;
    trace = null;
    seed = null;
    origin = null;
    resetLayers();
    map.removeLayer(lines);
    map.removeLayer(markers);
    const hadFocus = panel.contains(document.activeElement);
    panel.hidden = true;
    if (hadFocus) map.getContainer().focus({ preventScroll: true });
  }

  // The popup's "Trace network" button, or null for a result that is not part of a network.
  function popupButton(item, location = null) {
    const found = traceSeed(item);
    if (!found) return null;
    const button = element('button', 'popup-maps-link popup-trace', 'Trace network');
    button.type = 'button';
    button.title = `Follow the connected ${traceKinds[found.kind].label.toLowerCase()} from here`;
    button.addEventListener('click', () => {
      map.closePopup();
      start(item, location);
    });
    return button;
  }

  ui.stop.addEventListener('click', stop);
  ui.further.addEventListener('click', further);
  ui.fit.addEventListener('click', fit);
  ui.export.addEventListener('click', exportTrace);
  ui.clear.addEventListener('click', clear);
  ui.close.addEventListener('click', clear);
  ui.through.addEventListener('change', () => {
    if (!trace || controller) return;
    const waiting = setThroughStations(trace, ui.through.checked);
    if (waiting) statusText = '';
    render();
    if (waiting) notify(`Trace further follows the lines leaving ${waiting.toLocaleString()} ${waiting === 1 ? 'station' : 'stations'}`);
  });
  // Escape clears the trace unless something else used the key first: a dialog, the measure tool,
  // Compare or a field. An open popup closes first.
  document.addEventListener('keydown', event => {
    if (!trace || event.key !== 'Escape' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (typingTarget(event.target) || document.querySelector('dialog[open]') || event.target.closest?.('details[open]')) return;
    event.preventDefault();
    if (map.getContainer().querySelector('.leaflet-popup')) map.closePopup();
    else clear();
  });

  // Recolors the traced lines for the current theme; the newest step keeps its brighter look.
  // Station markers follow the stylesheet's --map-tool-trace on their own.
  function retheme() {
    for (const layer of drawn) {
      const wide = layer.options.weight > 4;
      layer.setStyle(fresh.includes(layer) ? (wide ? freshHalo() : freshCore()) : settledStyle(layer));
    }
  }

  return {
    start,
    stop,
    clear,
    retheme,
    popupButton,
    canTrace: item => Boolean(traceSeed(item)),
    get active() { return Boolean(trace); },
    get running() { return Boolean(controller); }
  };
}
