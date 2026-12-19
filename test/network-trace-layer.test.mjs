// Runs the network tracer's map and panel wiring against a tiny stand-in for the DOM and Leaflet, with
// the fixture Overpass answers, to check what the panel shows and what the buttons do.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/network-trace/${name}.json`, import.meta.url), 'utf8'));
const source = readFileSync(new URL('../public/network-trace-layer.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

class FakeElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parent = null;
    this.dataset = {};
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.className = '';
    this.text = '';
    const props = {};
    this.style = { props, setProperty: (key, value) => { props[key] = value; } };
    const classes = new Set();
    this.classList = { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)), contains: name => classes.has(name) };
  }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this.children = []; this.text = String(value); }
  set innerHTML(value) { throw new Error(`innerHTML was used: ${value}`); }
  append(...nodes) {
    for (const node of nodes) {
      const child = typeof node === 'string' ? Object.assign(new FakeElement('#text'), { text: node }) : node;
      child.parent = this;
      this.children.push(child);
    }
  }
  replaceChildren(...nodes) { this.children = []; this.text = ''; this.append(...nodes); }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  dispatch(type, event = {}) { for (const listener of this.listeners[type] ?? []) listener({ target: this, preventDefault() {}, ...event }); }
  click() { if (!this.disabled) this.dispatch('click'); }
  closest(selector) {
    for (let node = this; node; node = node.parent) if (node.tagName === selector.toUpperCase()) return node;
    return null;
  }
  contains(node) {
    for (let current = node; current; current = current.parent) if (current === this) return true;
    return false;
  }
  focus() { document.activeElement = this; }
  *all() { for (const child of this.children) { yield child; yield* child.all(); } }
  matches(selector) {
    const [, tag, key, value] = selector.match(/^(\w*)(?:\[data-([\w-]+)="([^"]+)"\])?$/) ?? [];
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    if (key) return this.dataset[key.replace(/-(\w)/g, (_, char) => char.toUpperCase())] === value;
    return Boolean(tag);
  }
  querySelector(selector) { for (const node of this.all()) if (node.matches(selector)) return node; return null; }
  querySelectorAll(selector) { return [...this.all()].filter(node => node.matches(selector)); }
}

function setup() {
  const keydown = [];
  globalThis.Element = FakeElement;
  globalThis.document = {
    activeElement: null,
    createElement: tag => new FakeElement(tag),
    querySelector: () => null,
    addEventListener: (type, listener) => type === 'keydown' && keydown.push(listener)
  };
  const added = new Set();
  const flights = [];
  const closed = [];
  globalThis.L = {
    Canvas: { extend: methods => class { constructor(options) { this.options = options; Object.assign(this, methods); } } },
    Browser: { retina: false },
    layerGroup: () => ({
      layers: new Set(),
      addLayer(layer) { this.layers.add(layer); return this; },
      clearLayers() { this.layers.clear(); },
      addTo(map) { added.add(this); return this; }
    }),
    polyline: (latlngs, options) => ({ latlngs, options, setStyle(style) { this.options = { ...this.options, ...style }; } }),
    divIcon: options => options,
    marker: (latlng, options) => ({ latlng, options, bindTooltip(content) { this.tooltip = content; return this; } }),
    latLngBounds: (southWest, northEast) => ({ southWest, northEast, pad() { return this; } }),
    latLng: value => value
  };
  const container = new FakeElement('div');
  const map = {
    createPane: () => ({ style: {} }),
    hasLayer: layer => added.has(layer),
    removeLayer: layer => added.delete(layer),
    getBounds: () => ({ contains: () => false }),
    getZoom: () => 12,
    closePopup: () => closed.push(true),
    getContainer: () => container
  };
  const panel = new FakeElement('section');
  panel.hidden = true;
  const names = ['title', 'source', 'bar', 'status', 'error', 'stats', 'found', 'stations', 'filters', 'stop', 'further', 'fit', 'export', 'clear', 'close'];
  for (const name of names) {
    const node = new FakeElement(['stop', 'further', 'fit', 'export', 'clear', 'close'].includes(name) ? 'button' : 'div');
    node.dataset.trace = name;
    panel.append(node);
  }
  const label = new FakeElement('label');
  const through = new FakeElement('input');
  through.type = 'checkbox';
  through.dataset.trace = 'through';
  label.append(through);
  panel.append(label);
  const ui = Object.fromEntries([...names, 'through'].map(name => [name, panel.querySelector(`[data-trace="${name}"]`)]));
  const press = key => keydown.forEach(listener => listener({ key, target: container, defaultPrevented: false, preventDefault() {} }));
  return { map, panel, ui, added, flights, closed, press };
}

const { createNetworkTracer, traceColors, traceErrorText } = await import('../public/network-trace-layer.js');
const { filterActions, paletteActions } = await import('../public/command-palette.js');
const seedLine = { type: 'way', id: 100, tags: fixture('power-step-1').elements[0].tags };

function answers(list) {
  const queries = [];
  return {
    queries,
    request: async (query, { signal, onNote }) => {
      queries.push(query);
      if (queries.length === 2) onNote('Trying another Overpass server (overpass-api.de)…');
      const answer = list[queries.length - 1];
      if (answer instanceof Error) throw answer;
      if (answer === 'hang') return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      return structuredClone(answer ?? { elements: [] });
    }
  };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 5));
async function until(check, tries = 400) {
  for (let index = 0; index < tries && !check(); index++) await settle();
  assert.ok(check(), 'timed out waiting');
}

test('the page has the tracer panel, its buttons and the results bar Trace button, outside the map controls', () => {
  for (const name of ['title', 'source', 'bar', 'status', 'error', 'stats', 'found', 'stations', 'filters', 'through', 'stop', 'further', 'fit', 'export', 'clear', 'close']) {
    assert.ok(html.includes(`data-trace="${name}"`), name);
  }
  assert.match(html, /<section class="sight-panel trace-panel" id="trace-panel"[^>]*hidden>/);
  const controls = html.slice(html.indexOf('<div class="map-controls">'), html.indexOf('<div class="goto-box"'));
  assert.doesNotMatch(controls, /trace/);
  assert.match(html, /id="trace-selected"[^>]*disabled/);
  assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|outerHTML/);
});

test('the command palette traces from the selected result through the results bar button', () => {
  const action = paletteActions.find(entry => entry.id === 'trace');
  assert.equal(action.target, '#trace-selected');
  for (const query of ['trace', 'network', 'tracer', 'substation']) assert.equal(filterActions(paletteActions, query)[0].action.id, 'trace', query);
});

test('offers the popup button only for results in a network', () => {
  const { map, panel } = setup();
  const tracer = createNetworkTracer({ map, panel, pause: 0, pause: 0, request: answers([]).request });
  assert.equal(tracer.popupButton({ type: 'node', id: 1, lat: 1, lon: 1, tags: { amenity: 'cafe' } }), null);
  const button = tracer.popupButton(seedLine, [38.6, -90.29]);
  assert.equal(button.textContent, 'Trace network');
  assert.match(button.title, /power network/);
  assert.equal(tracer.canTrace({ type: 'node', id: 5, lat: 1, lon: 1, tags: { power: 'pole' } }), true);
  assert.equal(tracer.canTrace(null), false);
});

test('traces from the popup, shows progress and findings, then fits, exports and clears', async () => {
  const { map, panel, ui, added, closed, press } = setup();
  const flights = [];
  const notes = [];
  const { queries, request } = answers(['power-step-1', 'power-step-2', 'power-step-3'].map(fixture));
  const tracer = createNetworkTracer({ map, panel, pause: 0, request, notify: note => notes.push(note), fly: (target, options) => flights.push({ target, options }) });
  tracer.popupButton(seedLine, [38.6, -90.29]).click();
  assert.equal(closed.length, 1, 'the popup closes');
  assert.equal(panel.hidden, false);
  assert.equal(tracer.running, true);
  assert.equal(ui.stop.disabled, false);
  assert.equal(ui.title.textContent, 'Power network trace');
  assert.equal(ui.source.textContent, 'From Test Ridge–River 345 kV (power=line) · way 100');
  await until(() => !tracer.running);
  assert.equal(queries.length, 3);
  assert.match(ui.status.textContent, /^Step 3 of 8 · 5 ways · 7\.\d\d km\. Done: nothing else connects/);
  assert.equal(ui.stop.disabled, true);
  assert.equal(ui.further.disabled, true);
  assert.equal(ui.fit.disabled, false);
  assert.equal(ui.error.hidden, true);
  const stats = ui.stats.children.map(row => row.textContent);
  assert.deepEqual(stats.slice(0, 1), ['Ways5']);
  assert.ok(stats.includes('Stations reached2'));
  assert.ok(stats.includes('Requests3'));
  assert.match(ui.found.textContent, /Voltages345 kV ×2138 kV ×212\.5 kV ×1/);
  assert.match(ui.found.textContent, /OperatorsAmeren Missouri ×3/);
  assert.deepEqual(ui.stations.children.map(item => item.children[0].textContent), ['Test Ridge Substation', 'Riverside Plant']);
  // Lines: a halo and a core for each step that found ways, drawn on the trace pane and not clickable.
  const [lines, markers] = [...added];
  const drawn = [...lines.layers];
  assert.equal(drawn.length, 4);
  assert.ok(drawn.every(layer => layer.options.interactive === false && layer.options.renderer));
  assert.equal(drawn.at(-1).options.color, traceColors.core, 'the last step loses its fresh look once the trace stops');
  assert.equal([...markers.layers].length, 2);
  assert.equal([...markers.layers][0].tooltip.textContent, 'Test Ridge Substationsubstation · 345 kV, 138 kV · Ameren Missouri');
  assert.equal(flights.length, 1, 'the map moves to the trace once, after the first step');
  ui.stations.children[0].children[0].click();
  assert.deepEqual(flights.at(-1).target.center.map(value => Number(value.toFixed(6))), [38.6, -90.26]);
  assert.equal(flights.at(-1).target.zoom, 16);
  ui.fit.click();
  assert.equal(flights.at(-1).options.label, 'Network trace');
  ui.export.click();
  assert.match(notes.at(-1), /Exported 5 traced ways and 2 stations/);
  press('Escape');
  assert.equal(panel.hidden, true);
  assert.equal(tracer.active, false);
  assert.equal(added.size, 0, 'the trace layers leave the map');
});

test('Stop keeps the trace, Trace further resumes it, and an error is shown without losing ways', async () => {
  const { map, panel, ui } = setup();
  const busy = Object.assign(new Error('Overpass is rate limiting requests. Retry in 30 seconds.'), { retryable: true });
  const { queries, request } = answers([fixture('power-step-1'), 'hang', busy, fixture('power-step-2'), fixture('power-step-3')]);
  const tracer = createNetworkTracer({ map, panel, pause: 0, request, fly: () => {} });
  tracer.start(seedLine, [38.6, -90.29]);
  await until(() => queries.length === 2);
  await settle();
  assert.equal(ui.status.textContent, 'Trying another Overpass server (overpass-api.de)…');
  ui.stop.click();
  await until(() => !tracer.running);
  assert.match(ui.status.textContent, /4 ways .* Stopped\. Trace further continues/);
  assert.equal(ui.further.disabled, false);
  ui.further.click();
  await until(() => !tracer.running);
  assert.equal(ui.error.hidden, false);
  assert.match(ui.error.textContent, /rate limiting requests\. Retry in 30 seconds\. What was traced is kept/);
  assert.match(ui.status.textContent, /4 ways/);
  ui.further.click();
  await until(() => !tracer.running);
  assert.equal(ui.error.hidden, true);
  assert.match(ui.status.textContent, /5 ways .* Done/);
});

test('ticking a filter traces again with it, and a river starts on its own name', async () => {
  const { map, panel, ui } = setup();
  const { queries, request } = answers([{ elements: [] }, { elements: [] }, { elements: [] }]);
  const tracer = createNetworkTracer({ map, panel, pause: 0, request, fly: () => {} });
  tracer.start({ type: 'way', id: 8, tags: { waterway: 'river', name: 'Mississippi River' } }, [38.6, -90.18]);
  await until(() => !tracer.running);
  assert.match(queries[0], /\["name"="Mississippi River"\]/);
  assert.equal(ui.filters.querySelector('input[data-key="name"]').checked, true);
  assert.equal(ui.through.closest('label').hidden, true, 'only power traces offer to pass through substations');
  const name = ui.filters.querySelector('input[data-key="name"]');
  name.checked = false;
  name.dispatch('change');
  await until(() => !tracer.running);
  assert.doesNotMatch(queries[1], /"name"/);
  tracer.start(seedLine);
  await until(() => !tracer.running);
  assert.equal(ui.through.closest('label').hidden, false);
  const voltage = ui.filters.querySelector('input[data-key="voltage"]');
  assert.equal(voltage.checked, false);
  assert.match(voltage.parent.textContent, /Same voltage: 345 kV/);
});

test('a substation found with only its center gets the white start marker once its outline is fetched', async () => {
  const { map, panel, added } = setup();
  const { queries, request } = answers([fixture('power-step-1'), { elements: [] }]);
  const tracer = createNetworkTracer({ map, panel, pause: 0, request, fly: () => {} });
  tracer.start({ type: 'way', id: 900, center: { lat: 38.6, lon: -90.26 }, tags: { power: 'substation', name: 'Test Ridge Substation' } }, [38.6, -90.26]);
  await until(() => !tracer.running);
  assert.match(queries[0], /way\(id:900\);\nout geom;/);
  const markers = [...[...added][1].layers];
  assert.equal(markers.length, 1);
  assert.match(markers[0].options.icon.className, /is-start/);
  assert.deepEqual(markers[0].latlng.map(value => Number(value.toFixed(6))), [38.6, -90.26]);
});

test('explains timeouts and unreachable servers', () => {
  assert.match(traceErrorText(Object.assign(new Error('x'), { name: 'TimeoutError' })), /took too long.*Trace further/);
  assert.match(traceErrorText(new TypeError('Failed to fetch')), /Could not reach Overpass/);
  assert.match(traceErrorText(new TypeError('NetworkError when attempting to fetch resource.')), /Could not reach Overpass/);
  assert.doesNotMatch(traceErrorText(new TypeError('x is not a function')), /Could not reach/);
  assert.equal(traceErrorText(new Error('What was traced is kept.')), 'What was traced is kept.');
});

test('recolors a drawn trace when the theme changes', async () => {
  const { setMapToolColors } = await import('../public/map-tool-colors.js');
  const { map, panel, added } = setup();
  const { request } = answers(['power-step-1', 'power-step-2', 'power-step-3'].map(fixture));
  const tracer = createNetworkTracer({ map, panel, pause: 0, request, fly: () => {} });
  tracer.popupButton(seedLine, [38.6, -90.29]).click();
  await until(() => !tracer.running);
  const drawn = [...[...added][0].layers];
  assert.ok(drawn.length >= 2);
  try {
    setMapToolColors({ trace: '#112233', traceCore: '#445566', traceFresh: '#778899' });
    assert.equal(traceColors.core, '#445566');
    tracer.retheme();
    for (const layer of drawn) {
      const halo = layer.options.weight > 4;
      assert.equal(layer.options.color, halo ? '#112233' : '#445566');
      assert.match(layer.options.glowColor, /^rgba\(17, 34, 51, /);
      assert.ok(layer.options.renderer, 'restyling keeps the trace renderer');
    }
  } finally {
    setMapToolColors(null);
    tracer.clear();
  }
});
