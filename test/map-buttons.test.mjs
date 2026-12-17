import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buttonColumnWidth, watchButtonColumn } from '../public/map-buttons.js';

const read = path => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const html = read('index.html');
const css = read('styles.css');
const theme = read('theme-command.css');
const app = read('app.js');

const controls = html.slice(html.indexOf('<div class="map-controls">'), html.indexOf('<div class="goto-box"'));
// The column's direct children, in order: each box with the ids of the buttons it holds.
const boxes = [...controls.matchAll(/^ {10}<(div|details)\b([^>]*)>([\s\S]*?)(?:<\/div>|<\/details>)$/gm)].map(([, tag, attributes, body]) => ({
  tag,
  attributes,
  ids: tag === 'details' ? [...body.matchAll(/<summary id="([\w-]+)"/g)].map(match => match[1]) : [...body.matchAll(/<button id="([\w-]+)"/g)].map(match => match[1])
}));
// The declarations of the top-level rule for exactly this selector (not one nested in a media query).
const rule = selector => {
  const start = css.split('\n').find(line => line.startsWith(`${selector}{`));
  assert.ok(start, `${selector} rule missing`);
  return start.slice(selector.length + 1, start.indexOf('}'));
};
const px = (text, pattern) => Number(text.match(pattern)?.[1]);

test('every map button keeps its id, label and keyboard attributes', () => {
  const expected = {
    'zoom-in': 'aria-label="Zoom in"',
    'zoom-out': 'aria-label="Zoom out"',
    'goto-toggle': 'aria-expanded="false" aria-controls="goto-box" aria-keyshortcuts="g"',
    'fit-map': 'aria-label="Fit results on map"',
    'locate-me': 'aria-label="Show my location"',
    'compare-toggle': 'aria-pressed="false" aria-controls="compare"',
    'terrain-3d-toggle': 'aria-pressed="false" aria-controls="terrain-3d"',
    'fire-toggle': 'aria-pressed="false" aria-controls="fire-bar"',
    'sight-toggle': 'aria-pressed="false" aria-controls="sight-panel"',
    'sun-toggle': 'aria-pressed="false" aria-controls="sun-panel"',
    'measure-toggle': 'aria-pressed="false" aria-controls="measure-panel"',
    'timeline-toggle': 'aria-pressed="false" aria-controls="timeline"',
    'heat-toggle': 'aria-label="Results heatmap" aria-pressed="false"',
    'cinema-toggle': 'aria-label="Cinematic camera" aria-pressed="true"',
    'cluster-toggle': 'aria-label="Group nearby pins into clusters" aria-pressed="true"',
    'radar-toggle': 'aria-label="Radar sweep while searching" aria-pressed="true"'
  };
  for (const [id, attributes] of Object.entries(expected)) {
    assert.equal(html.split(`id="${id}"`).length - 1, 1, `#${id} appears once`);
    const tag = controls.match(new RegExp(`<button id="${id}"[^>]*>`))?.[0];
    assert.ok(tag, `#${id} is in the button column`);
    assert.ok(tag.includes(attributes), `#${id} keeps ${attributes}`);
    assert.match(tag, / title="[^"]+"/, `#${id} keeps its title`);
  }
  assert.match(controls, /<summary id="map-style" title="Basemap: Dark" aria-label="Basemap: Dark">/);
  assert.equal([...controls.matchAll(/data-basemap="/g)].length, 5);
});

test('related buttons share a few labelled boxes, with the layers button third', () => {
  assert.deepEqual(boxes.map(box => box.ids), [
    ['zoom-in', 'zoom-out'],
    ['goto-toggle', 'fit-map', 'locate-me'],
    ['map-style'],
    ['compare-toggle', 'terrain-3d-toggle', 'fire-toggle'],
    ['sight-toggle', 'sun-toggle', 'measure-toggle', 'timeline-toggle'],
    ['heat-toggle', 'cinema-toggle', 'cluster-toggle', 'radar-toggle']
  ]);
  for (const box of boxes) {
    assert.match(box.attributes, /class="map-group/);
    if (box.tag === 'div') assert.match(box.attributes, /role="group" aria-label="[^"]+"/);
  }
  assert.match(boxes[2].attributes, /class="map-group map-layer-picker" id="map-layer-picker"/);
});

// Lays the boxes out the way the CSS does: a column that wraps into another column, leftward, once
// the next box would pass the column's max height.
function layout(mapHeight, phone = false) {
  const button = px(rule('.map-controls button,.map-layer-picker summary'), /height:(\d+)px/);
  const gap = px(rule('.map-controls'), /gap:(\d+)px/);
  const reserve = px(rule('.map-controls'), /max-height:calc\(100% - var\(--map-tools-edge\) - (\d+)px\)/);
  const edge = phone ? 12 : 16;
  const available = mapHeight - edge - reserve;
  const columns = [];
  let column = null;
  for (const box of boxes) {
    const height = box.ids.length * button + (box.ids.length - 1) + 2;
    if (!column || column.height + gap + height > available) {
      column = { height, top: [0], boxes: [box] };
      columns.push(column);
    } else {
      column.top.push(column.height + gap);
      column.boxes.push(box);
      column.height += gap + height;
    }
  }
  return { columns, edge, width: columns.length * (button + 2) + (columns.length - 1) * gap, available };
}

test('the button column fits short maps by wrapping into columns to the left', () => {
  assert.equal(layout(900).columns.length, 1);
  assert.equal(layout(700).columns.length, 1);
  assert.equal(layout(550).columns.length, 2);
  assert.equal(layout(400).columns.length, 2);
  // The shortest desktop maps (390px, or 350px in narrow windows) and the 410px phone map.
  assert.equal(layout(390).columns.length, 2);
  assert.equal(layout(350).columns.length, 3);
  assert.equal(layout(410, true).columns.length, 2);
  for (const height of [900, 700, 550, 400, 390, 350]) {
    const { columns, available } = layout(height);
    for (const column of columns) assert.ok(column.height <= available, `${height}px map: every column fits`);
  }
  assert.equal(layout(550).width, 80);
  assert.equal(layout(900).width, 36);
});

test('the basemap list opens left of the layers button and stays on the map', () => {
  assert.match(rule('.map-layer-options'), /position:absolute;right:calc\(100% \+ 7px\);bottom:0;/);
  assert.match(rule('.map-layer-picker'), /position:relative;z-index:1;overflow:visible/);
  assert.doesNotMatch(css, /\.map-controls \.map-layer-options\{/, 'no phone-only override is left');
  const options = [...controls.matchAll(/data-basemap="/g)].length;
  const listHeight = options * px(rule('.map-layer-options button'), /height:(\d+)px/) + 2;
  for (const [height, phone] of [[350, false], [390, false], [550, false], [900, false], [410, true]]) {
    const { columns, edge } = layout(height, phone);
    const index = columns[0].boxes.findIndex(box => box.ids[0] === 'map-style');
    assert.ok(index >= 0, `${height}px map: the layers button is in the first column`);
    const bottom = edge + columns[0].top[index] + 36;
    assert.ok(bottom - listHeight >= 0, `${height}px map: the list does not run off the top`);
    assert.ok(bottom <= height, `${height}px map: the list does not run off the bottom`);
  }
});

test('the open basemap list is drawn above the other map overlays and below modal UI', () => {
  const raised = px(rule('.map-controls:has(.map-layer-picker[open])'), /^z-index:(\d+)$/);
  assert.equal(raised, 5);
  assert.equal(px(rule('.map-controls'), /z-index:(\d+)/), 2, 'the closed column stays at its usual layer');
  // Overlays later in the map panel at the same layer would paint over the list, so it has to beat every one of them.
  for (const selector of ['.goto-box', '.map-bars', '.terrain-3d', '.sight-panel', '.timeline', '.flight-hud', '.compare', '.view-button', '.coord-hud', '.minimap']) {
    const layer = px(rule(selector), /z-index:(\d+)/);
    assert.ok(layer < raised, `${selector} (z-index ${layer}) stays under the open list`);
  }
  // The map panel is its own stacking context, and dialogs, the palette and toasts live outside it, so they stay on top.
  assert.match(rule('.map-panel'), /isolation:isolate/);
  const start = html.indexOf('<section class="map-panel"');
  let depth = 0;
  let end = -1;
  for (const match of html.slice(start).matchAll(/<\/?section\b/g)) {
    depth += match[0] === '<section' ? 1 : -1;
    if (depth === 0) {
      end = start + match.index;
      break;
    }
  }
  assert.ok(end > start, 'the map panel closes');
  const panel = html.slice(start, end);
  assert.ok(panel.includes('class="map-controls"') && panel.includes('id="sun-panel"'), 'the whole map panel is read');
  for (const part of ['<dialog', 'id="toast"', 'id="command-palette"']) assert.ok(!panel.includes(part), `${part} is outside the map panel`);
});

test('the column wraps leftward and lets map clicks through between its boxes', () => {
  const column = rule('.map-controls');
  for (const part of ['position:absolute', 'top:var(--map-tools-edge)', 'right:var(--map-tools-edge)', 'display:flex', 'flex-direction:column', 'flex-wrap:wrap-reverse', 'align-content:flex-start', 'width:calc(100% - 2 * var(--map-tools-edge))', 'pointer-events:none']) {
    assert.ok(column.includes(part), `.map-controls has ${part}`);
  }
  assert.match(rule('.map-controls>*'), /flex:none;pointer-events:auto/);
  assert.match(css, /\.map-panel\{[^}]*--map-tools-edge:16px;--map-tools-width:36px;--map-tools-clear:calc\(var\(--map-tools-edge\) \+ var\(--map-tools-width\)\)/);
  assert.match(css, /@media\(max-width:700px\)\{\.map-panel\{--map-tools-edge:12px\}\}/);
  assert.doesNotMatch(css, /\.map-controls\{top:12px;right:12px\}/);
  // The glass theme restyles the boxes but leaves the column's layout alone.
  assert.doesNotMatch(theme, /\.map-controls\{/);
  assert.doesNotMatch(theme, /\.map-group\{[^}]*(?:display|position|width|height|overflow)/);
});

test('overlays on the right side of the map keep clear of the measured column width', () => {
  const clear = [
    ['.goto-box', /right:calc\(var\(--map-tools-clear\) \+ 10px\);width:min\(390px,calc\(100% - 42px - var\(--map-tools-clear\)\)\)/],
    ['.minimap', /right:calc\(var\(--map-tools-clear\) \+ 10px\)/],
    ['.timeline', /right:calc\(var\(--map-tools-clear\) \+ 10px\)/],
    ['.map-bars', /right:calc\(var\(--map-tools-clear\) \+ 14px\)/],
    ['.flight-hud', /right:calc\(var\(--map-tools-clear\) \+ 10px\)/],
    ['.sight-panel', /width:min\(318px,calc\(100% - 30px - var\(--map-tools-clear\)\)\)/],
    ['.compare-bar', /max-width:calc\(100% - 30px - var\(--map-tools-clear\)\)/],
    ['#map .leaflet-right :is(.pin-legend,.heat-legend,.leaflet-control-scale)', /margin-right:calc\(var\(--map-tools-clear\) \+ 8px\)/]
  ];
  for (const [selector, pattern] of clear) assert.match(rule(selector), pattern, selector);
  // With the default one-column width these match the old fixed offsets (62px, 66px, 60px from the right).
  assert.doesNotMatch(css, /right:(?:58|60|62|66|100)px/);
  assert.doesNotMatch(css, /pin-legend\{margin-right:\d/);
  assert.match(css, /@media\(max-width:700px\)\{\.map-bars\{[^}]*right:calc\(var\(--map-tools-clear\) \+ 12px\)/);
  assert.match(css, /@media\(max-width:700px\)\{\.goto-box\{top:12px;width:calc\(100% - 34px - var\(--map-tools-clear\)\)\}\}/);
});

test('the column width is the distance from its right edge to its leftmost box', () => {
  const container = { left: 16, right: 600, width: 584, height: 500 };
  const box = (left, height = 71) => ({ left, right: left + 36, width: 36, height });
  assert.equal(buttonColumnWidth(container, [box(564), box(564), box(564)]), 36);
  assert.equal(buttonColumnWidth(container, [box(564), box(564), box(520)]), 80);
  assert.equal(buttonColumnWidth(container, [box(564), box(520), box(476.4)]), 124);
  // A hidden box, or a hidden map, does not count.
  assert.equal(buttonColumnWidth(container, [box(564), { left: 0, right: 0, width: 0, height: 0 }]), 36);
  assert.equal(buttonColumnWidth({ left: 0, right: 0, width: 0, height: 0 }, [{ left: 0, right: 0, width: 0, height: 0 }]), null);
  assert.equal(buttonColumnWidth(container, []), null);
  assert.equal(buttonColumnWidth(undefined, [box(564)]), null);
});

test('the map panel learns the column width and follows it when the map resizes', () => {
  let left = 564;
  const children = Array.from({ length: 6 }, (_, index) => ({ getBoundingClientRect: () => ({ left: index < 4 ? 564 : left, width: 36, height: 71 }) }));
  const column = { children, getBoundingClientRect: () => ({ right: 600 }) };
  const set = [];
  const panel = { style: { setProperty: (name, value) => set.push([name, value]) } };
  const observed = [];
  let callback = null;
  class Observer {
    constructor(fn) { callback = fn; }
    observe(element) { observed.push(element); }
    disconnect() { observed.length = 0; }
  }
  const watcher = watchButtonColumn(panel, column, { Observer });
  assert.deepEqual(set, [['--map-tools-width', '36px']]);
  assert.deepEqual(observed, [panel, column]);
  callback();
  assert.equal(set.length, 1, 'an unchanged width is not set again');
  left = 520;
  callback();
  assert.deepEqual(set.at(-1), ['--map-tools-width', '80px']);
  watcher.stop();
  assert.equal(observed.length, 0);
  // Without ResizeObserver it measures once; without a column it does nothing.
  const once = [];
  watchButtonColumn({ style: { setProperty: (...args) => once.push(args) } }, column, { Observer: undefined });
  assert.deepEqual(once, [['--map-tools-width', '80px']]);
  assert.doesNotThrow(() => watchButtonColumn(panel, null).stop());
  assert.match(app, /import \{ watchButtonColumn \} from '\.\/map-buttons\.js';/);
  assert.match(app, /watchButtonColumn\(mapPanel, mapPanel\.querySelector\('\.map-controls'\)\);/);
});
