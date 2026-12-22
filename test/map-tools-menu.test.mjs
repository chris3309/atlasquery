import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  activeCount, countedTools, createDisclosureMenu, isFocusableItem, isOn, linkMenu, menuDocumentAction, menuItemSemantics,
  menuKeyAction, menuMaxHeight, nextMenuIndex, startMenuIndex, toolsSummary
} from '../public/map-tools-menu.js';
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
  assert.equal(buttons.length, 16);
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
class FakeElement {
  constructor(name) {
    this.name = name;
    this.attributes = {};
    this.listeners = {};
    this.dataset = {};
    this.disabled = false;
    this.hidden = false;
  }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  closest() { return null; }
  focus() { globalThis.document.activeElement = this; }
}

function fakeMenu({ count = 1, preferChecked = false, setup = () => {} } = {}) {
  const docListeners = {};
  const summary = new FakeElement('summary');
  summary.focused = 0;
  summary.focus = function () { this.focused += 1; globalThis.document.activeElement = this; };
  const items = Array.from({ length: count }, (_, index) => {
    const item = new FakeElement(`item${index}`);
    item.focus = function () { this.ownFocus = (this.ownFocus || 0) + 1; globalThis.document.activeElement = this; };
    return item;
  });
  const details = new FakeElement('details');
  details.open = false;
  details.querySelector = () => summary;
  details.contains = node => node === summary || items.includes(node);
  globalThis.document = {
    body: {},
    activeElement: null,
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); }
  };
  // The summary's own click toggles the menu, unless a listener cancels it, as in a browser.
  summary.click = () => {
    let prevented = false;
    (summary.listeners.click || []).forEach(fn => fn({ preventDefault() { prevented = true; } }));
    if (!prevented) details.open = !details.open;
  };
  setup({ summary, items, details });
  createDisclosureMenu({ details, items, preferChecked });
  const fire = (map, type, event) => (map[type] || []).forEach(fn => fn(event));
  const key = (target, keyName, extra = {}) => {
    let prevented = false;
    let stopped = false;
    fire(details.listeners, 'keydown', {
      key: keyName, target, ...extra,
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; }
    });
    return { prevented, stopped };
  };
  return {
    details, summary, items, item: items[0], key,
    fire: (type, event) => fire(details.listeners, type, event),
    fireDoc: (type, event) => fire(docListeners, type, event),
    clickItem: index => fire(items[index].listeners, 'click', {}),
    toggle: () => fire(details.listeners, 'toggle', {})
  };
}

test('Escape closes the menu and returns focus to its button', () => {
  const page = fakeMenu();
  page.details.open = true;
  const { stopped } = page.key(page.item, 'Escape');
  assert.equal(page.details.open, false);
  assert.equal(page.summary.focused, 1);
  assert.equal(stopped, true, 'Escape does not also close the panel underneath');
  delete globalThis.document;
});

test('a click outside closes the menu, a click inside does not', () => {
  const page = fakeMenu();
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
  page.details.open = true;
  page.clickItem(0);
  assert.equal(page.details.open, false);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(page.summary.focused, 1, 'focus is not dropped on the page body');
  delete globalThis.document;
});

test('arrow keys move through the items, wrapping, and skip a disabled one', () => {
  const page = fakeMenu({ count: 4, setup: ({ items }) => { items[2].disabled = true; } });
  page.details.open = true;
  const { prevented } = page.key(page.items[0], 'ArrowDown');
  assert.equal(prevented, true, 'the page does not scroll');
  assert.equal(document.activeElement, page.items[1]);
  page.key(page.items[1], 'ArrowDown');
  assert.equal(document.activeElement, page.items[3], 'the disabled item is skipped');
  page.key(page.items[3], 'ArrowDown');
  assert.equal(document.activeElement, page.items[0], 'it wraps to the top');
  page.key(page.items[0], 'ArrowUp');
  assert.equal(document.activeElement, page.items[3], 'and back to the bottom');
  page.key(page.items[3], 'Home');
  assert.equal(document.activeElement, page.items[0]);
  page.key(page.items[0], 'End');
  assert.equal(document.activeElement, page.items[3]);
  delete globalThis.document;
});

test('keys with Ctrl, Alt or Meta are left for shortcuts', () => {
  const page = fakeMenu({ count: 2 });
  page.details.open = true;
  page.items[0].focus();
  const { prevented } = page.key(page.items[0], 'ArrowDown', { ctrlKey: true });
  assert.equal(prevented, false);
  assert.equal(document.activeElement, page.items[0]);
  delete globalThis.document;
});

test('opening from the keyboard focuses the first item; a mouse click leaves focus on the button', () => {
  const page = fakeMenu({ count: 3 });
  page.key(page.summary, 'Enter');
  page.summary.click();
  page.toggle();
  assert.equal(document.activeElement, page.items[0]);
  assert.equal(page.summary.getAttribute('aria-expanded'), 'true');
  page.summary.click();
  page.toggle();
  assert.equal(page.summary.getAttribute('aria-expanded'), 'false');
  document.activeElement = page.summary;
  page.summary.listeners.pointerdown.forEach(fn => fn({}));
  page.summary.click();
  page.toggle();
  assert.equal(document.activeElement, page.summary, 'a mouse user stays on the button, as before');
  delete globalThis.document;
});

test('ArrowDown and ArrowUp on the button open the menu on the first or last item', () => {
  const page = fakeMenu({ count: 3 });
  page.key(page.summary, 'ArrowUp');
  assert.equal(page.details.open, true);
  page.toggle();
  assert.equal(document.activeElement, page.items[2]);
  page.key(page.items[2], 'Escape');
  page.toggle();
  page.key(page.summary, 'ArrowDown');
  page.toggle();
  assert.equal(document.activeElement, page.items[0]);
  delete globalThis.document;
});

test('a menu whose button refuses to open stays shut on ArrowDown', () => {
  const page = fakeMenu({
    count: 2,
    setup: ({ summary }) => summary.addEventListener('click', event => event.preventDefault())
  });
  page.key(page.summary, 'ArrowDown');
  assert.equal(page.details.open, false);
  delete globalThis.document;
});

test('the Theme menu opens from the keyboard on the checked theme', () => {
  const page = fakeMenu({
    count: 3,
    preferChecked: true,
    setup: ({ items }) => items.forEach((item, index) => {
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(index === 2));
    })
  });
  assert.equal(page.items[0].getAttribute('role'), 'menuitemradio', 'an item that has a role keeps it');
  page.key(page.summary, 'ArrowDown');
  page.toggle();
  assert.equal(document.activeElement, page.items[2]);
  delete globalThis.document;
});

test('Tab closes the menu and goes on; Shift+Tab closes it back onto the button', () => {
  const page = fakeMenu({ count: 2 });
  page.details.open = true;
  page.items[1].focus();
  const tab = page.key(page.items[1], 'Tab');
  assert.equal(tab.prevented, false, 'the browser moves focus on past the menu');
  assert.equal(page.details.open, false);
  assert.equal(document.activeElement, page.summary, 'from the button, so the closed items are not in the way');
  page.details.open = true;
  page.items[0].focus();
  const back = page.key(page.items[0], 'Tab', { shiftKey: true });
  assert.equal(back.prevented, true);
  assert.equal(page.details.open, false);
  assert.equal(document.activeElement, page.summary);
  delete globalThis.document;
});

test('focus moving to another control closes the menu', () => {
  const page = fakeMenu({ count: 2 });
  page.details.open = true;
  page.fire('focusout', { relatedTarget: page.items[1] });
  assert.equal(page.details.open, true, 'moving between items keeps it open');
  page.fire('focusout', { relatedTarget: null });
  assert.equal(page.details.open, true, 'switching windows keeps it open');
  page.fire('focusout', { relatedTarget: {} });
  assert.equal(page.details.open, false);
  delete globalThis.document;
});

test('items become menu items out of the tab order, and toggles say whether they are on', () => {
  const page = fakeMenu({
    count: 3,
    setup: ({ items }) => {
      items[0].setAttribute('aria-pressed', 'true');
      items[1].setAttribute('aria-expanded', 'false');
    }
  });
  assert.deepEqual(page.items.map(item => item.getAttribute('role')), ['menuitemcheckbox', 'menuitemcheckbox', 'menuitem']);
  assert.deepEqual(page.items.map(item => item.getAttribute('aria-checked')), ['true', 'false', null]);
  assert.ok(page.items.every(item => item.getAttribute('tabindex') === '-1'));
  assert.equal(page.summary.getAttribute('aria-haspopup'), 'menu');
  assert.equal(page.summary.getAttribute('aria-expanded'), 'false');
  delete globalThis.document;
});

test('next-item math wraps, skips items that cannot take focus and handles odd input', () => {
  const all = [true, true, true];
  assert.equal(nextMenuIndex(all, 0, 'ArrowDown'), 1);
  assert.equal(nextMenuIndex(all, 2, 'ArrowDown'), 0);
  assert.equal(nextMenuIndex(all, 0, 'ArrowUp'), 2);
  assert.equal(nextMenuIndex(all, -1, 'ArrowDown'), 0);
  assert.equal(nextMenuIndex(all, -1, 'ArrowUp'), 2);
  assert.equal(nextMenuIndex([false, true, false, true, false], 3, 'ArrowDown'), 1);
  assert.equal(nextMenuIndex([false, true, false, true, false], 1, 'ArrowUp'), 3);
  assert.equal(nextMenuIndex([false, true, false, true, false], 4, 'Home'), 1);
  assert.equal(nextMenuIndex([false, true, false, true, false], 0, 'End'), 3);
  assert.equal(nextMenuIndex([false, true, false], 1, 'ArrowDown'), 1, 'a lone item stays put');
  assert.equal(nextMenuIndex([false, false], 0, 'ArrowDown'), -1);
  assert.equal(nextMenuIndex([], 0, 'Home'), -1);
  assert.equal(nextMenuIndex(undefined, 0, 'ArrowDown'), -1);
  assert.equal(nextMenuIndex(all, 1, 'x'), -1);
  assert.equal(nextMenuIndex(all, 9, 'ArrowDown'), 0, 'an out-of-range start counts as none');
});

test('which items can take focus, and where a menu opens', () => {
  assert.equal(isFocusableItem({}), true);
  assert.equal(isFocusableItem({ disabled: true }), false);
  assert.equal(isFocusableItem({ hidden: true }), false);
  assert.equal(isFocusableItem({ ariaDisabled: 'true' }), false);
  assert.equal(isFocusableItem({ ariaDisabled: 'false' }), true);
  assert.equal(isFocusableItem(null), false);
  const states = [{ disabled: true }, {}, { checked: true }, {}];
  assert.equal(startMenuIndex(states), 1);
  assert.equal(startMenuIndex(states, { preferChecked: true }), 2);
  assert.equal(startMenuIndex([{}, { checked: true, disabled: true }], { preferChecked: true }), 0, 'a disabled checked item is passed over');
  assert.equal(startMenuIndex([{ disabled: true }]), -1);
  assert.equal(startMenuIndex(undefined), -1);
});

test('menu item roles follow the tool state attributes', () => {
  assert.deepEqual(menuItemSemantics({ 'aria-pressed': 'true' }), { role: 'menuitemcheckbox', checked: 'true' });
  assert.deepEqual(menuItemSemantics({ 'aria-pressed': 'false' }), { role: 'menuitemcheckbox', checked: 'false' });
  assert.deepEqual(menuItemSemantics({ 'aria-expanded': 'true', 'aria-pressed': null }), { role: 'menuitemcheckbox', checked: 'true' });
  assert.deepEqual(menuItemSemantics({ 'aria-pressed': null, 'aria-expanded': null }), { role: 'menuitem', checked: null });
  assert.deepEqual(menuItemSemantics(undefined), { role: 'menuitem', checked: null });
});

test('what each key does on the button and in the open menu', () => {
  assert.equal(menuKeyAction({ key: 'ArrowDown', onSummary: true }), 'open-first');
  assert.equal(menuKeyAction({ key: 'ArrowUp', onSummary: true }), 'open-last');
  assert.equal(menuKeyAction({ key: 'ArrowDown', onSummary: true, open: true }), 'first');
  assert.equal(menuKeyAction({ key: 'ArrowUp', onSummary: true, open: true }), 'last');
  assert.equal(menuKeyAction({ key: 'Enter', onSummary: true }), null, 'Enter and Space keep the browser toggle');
  assert.equal(menuKeyAction({ key: ' ', onSummary: true }), null);
  assert.equal(menuKeyAction({ key: 'Escape', onSummary: true, open: true }), 'close');
  assert.equal(menuKeyAction({ key: 'Escape', onSummary: true }), null);
  assert.equal(menuKeyAction({ key: 'ArrowDown', open: true }), 'next');
  assert.equal(menuKeyAction({ key: 'ArrowUp', open: true }), 'previous');
  assert.equal(menuKeyAction({ key: 'Home', open: true }), 'first');
  assert.equal(menuKeyAction({ key: 'End', open: true }), 'last');
  assert.equal(menuKeyAction({ key: 'Escape', open: true }), 'close');
  assert.equal(menuKeyAction({ key: 'Tab', open: true }), 'leave');
  assert.equal(menuKeyAction({ key: 'Tab', open: true, shiftKey: true }), 'close');
  assert.equal(menuKeyAction({ key: 'g', open: true }), null, 'letters stay with the keyboard shortcuts');
  assert.equal(menuKeyAction({ key: 'ArrowDown' }), null, 'a closed menu ignores keys on its hidden items');
  assert.equal(menuKeyAction({ key: 'ArrowDown', open: true, modified: true }), null);
  assert.equal(menuKeyAction(), null);
});

test('the three menus say they open a menu, and their groups are labelled', () => {
  const themeMenu = between('<details class="theme-menu" id="theme-menu"', '</details>');
  for (const [menu, id] of [[toolsMenu, 'map-tools-menu'], [exportMenu, 'export-options'], [themeMenu, 'theme-options']]) {
    assert.match(menu, new RegExp(`<summary[^>]*aria-haspopup="menu"[^>]*aria-controls="${id}"`));
    assert.match(menu, new RegExp(`id="${id}"[^>]*role="menu"`));
  }
  const groups = [...toolsMenu.matchAll(/role="group" aria-labelledby="([\w-]+)"/g)].map(match => match[1]);
  assert.equal(groups.length, 4);
  for (const id of groups) assert.match(toolsMenu, new RegExp(`<p class="map-tools-heading" aria-hidden="true" id="${id}">`));
});

test('a document key or focus event closes an open menu only from outside it', () => {
  assert.equal(menuDocumentAction({ type: 'focusin', open: true }), 'close');
  assert.equal(menuDocumentAction({ type: 'focusin', open: true, inside: true }), null);
  assert.equal(menuDocumentAction({ type: 'focusin', open: false }), null);
  assert.equal(menuDocumentAction({ type: 'keydown', key: 'Escape', open: true }), 'close-escape');
  assert.equal(menuDocumentAction({ type: 'keydown', key: 'Escape', open: true, inside: true }), null, 'the menu handles its own Escape');
  assert.equal(menuDocumentAction({ type: 'keydown', key: 'Escape', open: true, modified: true }), null);
  assert.equal(menuDocumentAction({ type: 'keydown', key: 'g', open: true }), null);
});

test('focus landing outside an open menu closes it, wherever it came from', () => {
  const page = fakeMenu();
  page.details.open = true;
  page.fireDoc('focusin', { type: 'focusin', target: page.item });
  assert.equal(page.details.open, true);
  page.fireDoc('focusin', { type: 'focusin', target: { id: 'goto-input' } });
  assert.equal(page.details.open, false);
  delete globalThis.document;
});

test('Escape with focus outside an open menu closes it and stops there', () => {
  const page = fakeMenu();
  page.details.open = true;
  let prevented = false;
  let stopped = false;
  page.fireDoc('keydown', {
    type: 'keydown', key: 'Escape', target: { id: 'results' },
    preventDefault() { prevented = true; }, stopPropagation() { stopped = true; }
  });
  assert.equal(page.details.open, false);
  assert.ok(prevented && stopped, 'the tool panel under the menu keeps its Escape');
  // With the menu shut, Escape goes on to whatever else handles it.
  stopped = false;
  page.fireDoc('keydown', { type: 'keydown', key: 'Escape', target: {}, preventDefault() {}, stopPropagation() { stopped = true; } });
  assert.equal(stopped, false);
  delete globalThis.document;
});

test('opening one linked menu closes the others', () => {
  const listeners = {};
  globalThis.document = { addEventListener(type, fn) { (listeners[type] ||= []).push(fn); } };
  const make = () => {
    const own = {};
    const details = {
      open: false,
      contains: () => false,
      addEventListener(type, fn) { (own[type] ||= []).push(fn); },
      toggle() { own.toggle.forEach(fn => fn({})); }
    };
    linkMenu({ details, close: () => { details.open = false; } });
    return details;
  };
  const first = make();
  const second = make();
  first.open = true;
  first.toggle();
  second.open = true;
  second.toggle();
  assert.equal(first.open, false);
  assert.equal(second.open, true);
  first.open = true;
  first.toggle();
  assert.equal(second.open, false);
  delete globalThis.document;
});
