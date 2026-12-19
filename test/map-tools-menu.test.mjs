import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { activeCount, countedTools, createDisclosureMenu, isOn, menuMaxHeight, toolsSummary } from '../public/map-tools-menu.js';
import { paletteActions } from '../public/command-palette.js';

const read = path => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const html = read('index.html');
const css = read('styles.css');

// The map buttons that sat in the column before the Map tools menu. Each must still be in the page, once.
const formerButtons = [
  'zoom-in', 'zoom-out', 'fit-map', 'goto-toggle', 'locate-me', 'compare-toggle', 'timeline-toggle',
  'terrain-3d-toggle', 'fire-toggle', 'measure-toggle', 'sight-toggle', 'sun-toggle', 'heat-toggle',
  'cluster-toggle', 'cinema-toggle', 'radar-toggle'
];
const between = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));
const toolsMenu = between('<details class="map-group map-tools" id="map-tools"', '</details>');
const exportMenu = between('<details class="export-menu" id="export-menu"', '</details>');

test('a tool counts as on when aria-pressed or aria-expanded says so', () => {
  assert.equal(isOn({ 'aria-pressed': 'true' }), true);
  assert.equal(isOn({ 'aria-expanded': 'true' }), true);
  assert.equal(isOn({ 'aria-pressed': 'false', 'aria-expanded': 'false' }), false);
  assert.equal(isOn({}), false);
  assert.equal(isOn(undefined), false);
});

test('only map tools count toward the badge, not display settings', () => {
  const states = {
    'measure-toggle': { 'aria-pressed': 'true' },
    'compare-toggle': { 'aria-expanded': 'true' },
    'sun-toggle': { 'aria-pressed': 'false' },
    'cluster-toggle': { 'aria-pressed': 'true' },
    'radar-toggle': { 'aria-pressed': 'true' },
    'cinema-toggle': { 'aria-pressed': 'true' }
  };
  assert.equal(activeCount(states), 2);
  assert.equal(activeCount({}), 0);
  assert.equal(activeCount(undefined), 0);
  for (const setting of ['cluster-toggle', 'cinema-toggle', 'radar-toggle']) assert.ok(!countedTools.includes(setting));
});

test('the Map tools button names how many tools are on', () => {
  assert.deepEqual(toolsSummary(0), { badge: '', label: 'Map tools' });
  assert.deepEqual(toolsSummary(3), { badge: '3', label: 'Map tools, 3 on' });
  assert.deepEqual(toolsSummary(-1), { badge: '', label: 'Map tools' });
  assert.deepEqual(toolsSummary('junk'), { badge: '', label: 'Map tools' });
});

test('the menu fits the map panel but keeps a few rows on a short map', () => {
  assert.equal(menuMaxHeight(600), 568);
  assert.equal(menuMaxHeight(120), 160);
  assert.equal(menuMaxHeight(0), null);
  assert.equal(menuMaxHeight(undefined), null);
  assert.equal(menuMaxHeight(500, 100), 400);
});

test('every former map button is still on the page once, and the tools sit in the Map tools menu', () => {
  for (const id of formerButtons) {
    assert.equal(html.split(`id="${id}"`).length - 1, 1, id);
  }
  for (const id of countedTools) assert.ok(toolsMenu.includes(`id="${id}"`), `${id} is in Map tools`);
  for (const id of ['locate-me', 'cluster-toggle', 'cinema-toggle', 'radar-toggle']) {
    assert.ok(toolsMenu.includes(`id="${id}"`), `${id} is in Map tools`);
  }
  for (const id of ['zoom-in', 'zoom-out', 'fit-map']) assert.ok(!toolsMenu.includes(`id="${id}"`), `${id} stays in the column`);
});

test('the menus are closed <details>, not hidden, so the palette and shortcuts can still press their buttons', () => {
  assert.ok(!/<details[^>]*id="map-tools"[^>]*\shidden/.test(html));
  assert.ok(!/<details[^>]*id="export-menu"[^>]*\shidden/.test(html));
  assert.ok(!/data-map-tools="menu"[^>]*\shidden/.test(html));
  for (const id of ['export', 'export-csv', 'export-kml', 'export-gpx']) {
    assert.ok(exportMenu.includes(`id="${id}"`), `${id} is in the Export menu`);
  }
  const ids = new Set([...html.matchAll(/id="([\w-]+)"/g)].map(match => match[1]));
  for (const action of paletteActions) {
    const id = action.target.match(/^#([\w-]+)$/)?.[1];
    if (id) assert.ok(ids.has(id), `${action.id} targets #${id}`);
  }
});

test('each tool in the menu has a visible label and keeps its title', () => {
  const buttons = [...toolsMenu.matchAll(/<button[^>]*id="([\w-]+)"[^>]*>([\s\S]*?)<\/button>/g)];
  assert.equal(buttons.length, 14);
  for (const [whole, id, inner] of buttons) {
    assert.match(whole, /title="[^"]+"/, `${id} keeps a title`);
    assert.match(inner, /<span>[^<]+<\/span>/, `${id} has a visible label`);
  }
});

test('the plain Satellite layer is gone and Wayback is offered as Satellite (Wayback)', () => {
  assert.ok(!html.includes('data-basemap="satellite"'));
  assert.match(html, /data-basemap="wayback"[^>]*>[\s\S]*?Satellite \(Wayback\)/);
  assert.ok(!read('app.js').includes('cloudless'), 'the EOx tiles are no longer loaded');
});

test('the menu opens beside the button column and scrolls when the map is short', () => {
  assert.match(css, /\.map-tools-menu\{[^}]*position:absolute/);
  assert.match(css, /\.map-tools-menu\{[^}]*right:calc\(100% \+ 8px\)/);
  assert.match(css, /\.map-tools-menu\{[^}]*overflow:auto/);
  assert.match(css, /\.export-menu summary\[aria-disabled=true\]/);
  const raised = Number(css.match(/\.map-controls:has\(details\[open\]\)\{z-index:(\d+)\}/)?.[1]);
  const highest = Math.max(...['sight-panel', 'timeline', 'goto-box', 'map-bars', 'compare']
    .map(name => Number(css.match(new RegExp(`\\.${name}\\{[^}]*z-index:(\\d+)`))?.[1] ?? 0)));
  assert.ok(raised > highest, `an open menu (z-index ${raised}) draws over the map panels (up to ${highest})`);
});

// A minimal stand-in for the page, enough to drive one <details> menu.
function fakeMenu() {
  const listeners = {};
  const docListeners = {};
  const summary = { focused: 0, focus() { this.focused += 1; globalThis.document.activeElement = this; } };
  const item = {
    clicks: [],
    focus() { this.ownFocus = (this.ownFocus || 0) + 1; },
    addEventListener(type, fn) { this.clicks.push(fn); }
  };
  const details = {
    open: false,
    querySelector: () => summary,
    contains: node => node === summary || node === item,
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); }
  };
  globalThis.document = {
    body: {},
    activeElement: null,
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); }
  };
  const fire = (map, type, event) => (map[type] || []).forEach(fn => fn(event));
  return { details, summary, item, fire: (type, event) => fire(listeners, type, event), fireDoc: (type, event) => fire(docListeners, type, event) };
}

test('Escape closes the menu and returns focus to its button', () => {
  const page = fakeMenu();
  createDisclosureMenu({ details: page.details, items: [page.item] });
  page.details.open = true;
  let stopped = false;
  page.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() { stopped = true; } });
  assert.equal(page.details.open, false);
  assert.equal(page.summary.focused, 1);
  assert.equal(stopped, true, 'Escape does not also close the panel underneath');
  delete globalThis.document;
});

test('a click outside closes the menu, a click inside does not', () => {
  const page = fakeMenu();
  createDisclosureMenu({ details: page.details, items: [page.item] });
  page.details.open = true;
  page.fireDoc('pointerdown', { target: page.item });
  assert.equal(page.details.open, true);
  page.fireDoc('pointerdown', { target: {} });
  assert.equal(page.details.open, false);
  assert.equal(page.summary.focused, 0, 'a click elsewhere leaves focus where the user put it');
  delete globalThis.document;
});

test('a tool that hands focus back to its hidden button gives it to the menu button instead', () => {
  const page = fakeMenu();
  createDisclosureMenu({ details: page.details, items: [page.item] });
  page.item.focus();
  assert.equal(page.summary.focused, 1);
  assert.equal(page.item.ownFocus, undefined);
  page.details.open = true;
  page.item.focus();
  assert.equal(page.item.ownFocus, 1);
  delete globalThis.document;
});

test('choosing a tool closes the menu and keeps focus on the menu button', async () => {
  const page = fakeMenu();
  createDisclosureMenu({ details: page.details, items: [page.item] });
  page.details.open = true;
  page.item.clicks.forEach(fn => fn({}));
  assert.equal(page.details.open, false);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(page.summary.focused, 1, 'focus is not dropped on the page body');
  delete globalThis.document;
});
