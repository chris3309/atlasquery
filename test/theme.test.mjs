import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { applyTheme, createThemePicker, defaultTheme, parseTheme, preferredBasemap, readTheme, themeClasses, themeInfo, themeList, themes, themeStorageKey, writeTheme } from '../public/theme.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key)
  };
}

const throwing = {
  getItem() { throw new Error('blocked'); },
  setItem() { throw new Error('quota'); },
  removeItem() { throw new Error('blocked'); }
};

function fakeRoot(...initial) {
  const classes = new Set(initial);
  return {
    classes,
    classList: {
      add: name => classes.add(name),
      toggle: (name, on) => (on ? classes.add(name) : classes.delete(name), on)
    }
  };
}

test('offers the six new themes, Classic and Command, with Analyst as the default', () => {
  assert.equal(themeStorageKey, 'atlas-query-theme');
  assert.equal(defaultTheme, 'analyst');
  assert.deepEqual(themes, ['analyst', 'daylight', 'field', 'terminal', 'nightops', 'cartographer', 'classic', 'command']);
  for (const theme of themeList) {
    assert.match(theme.color, /^#[0-9a-f]{6}$/, theme.id);
    assert.match(theme.background, /^#[0-9a-f]{6}$/, theme.id);
    assert.match(theme.accent, /^#[0-9a-f]{6}$/, theme.id);
    assert.ok(['dark', 'light'].includes(theme.tone), theme.id);
    assert.ok(theme.label, theme.id);
  }
});

test('parses only known theme names and falls back to the default', () => {
  assert.equal(parseTheme('command'), 'command');
  assert.equal(parseTheme(' Daylight \n'), 'daylight');
  assert.equal(parseTheme('night-ops'), 'nightops');
  // 'default' was the name of today's Classic look before there were more themes.
  assert.equal(parseTheme('default'), 'classic');
  for (const value of [null, undefined, '', 'on', 'true', '"command"', '{"theme":"command"}', 'commandcenter', 'light', 'dark', 1, {}, ['command']]) {
    assert.equal(parseTheme(value), 'analyst', `value ${JSON.stringify(value)}`);
  }
});

test('reads the stored theme, and the default when storage is empty, broken or missing', () => {
  assert.equal(readTheme(memoryStorage({ [themeStorageKey]: 'command' })), 'command');
  assert.equal(readTheme(memoryStorage({ [themeStorageKey]: 'terminal' })), 'terminal');
  assert.equal(readTheme(memoryStorage({ [themeStorageKey]: 'garbage' })), 'analyst');
  assert.equal(readTheme(memoryStorage()), 'analyst');
  assert.equal(readTheme(throwing), 'analyst');
  assert.equal(readTheme(null), 'analyst');
  assert.equal(readTheme(undefined), 'analyst');
});

test('writes a chosen theme and clears the key for the default theme', () => {
  const storage = memoryStorage();
  assert.equal(writeTheme(storage, 'cartographer'), true);
  assert.equal(storage.data.get(themeStorageKey), 'cartographer');
  assert.equal(readTheme(storage), 'cartographer');
  assert.equal(writeTheme(storage, 'classic'), true);
  assert.equal(storage.data.get(themeStorageKey), 'classic');
  assert.equal(writeTheme(storage, 'analyst'), true);
  assert.equal(storage.data.has(themeStorageKey), false);
  assert.equal(writeTheme(storage, 'nonsense'), true);
  assert.equal(storage.data.has(themeStorageKey), false);
});

test('reports a failed write instead of throwing', () => {
  assert.equal(writeTheme(throwing, 'command'), false);
  assert.equal(writeTheme(null, 'command'), false);
});

test('applies one class to the root element, and none for Classic', () => {
  const root = fakeRoot('other');
  assert.equal(applyTheme(root, 'command'), 'command');
  assert.deepEqual([...root.classes].sort(), ['other', 'theme-command']);
  assert.equal(applyTheme(root, 'field'), 'field');
  assert.deepEqual([...root.classes].sort(), ['other', 'theme-field']);
  assert.equal(applyTheme(root, 'classic'), 'classic');
  assert.deepEqual([...root.classes], ['other']);
  assert.equal(applyTheme(root, 'bogus'), 'analyst');
  assert.deepEqual([...root.classes].sort(), ['other', 'theme-analyst']);
  assert.equal(themeClasses.classic, undefined);
});

test('looks up a theme by name', () => {
  assert.equal(themeInfo('nightops').label, 'Night ops');
  assert.equal(themeInfo('nonsense').id, 'analyst');
});

test('switches a street basemap to the theme tone and leaves imagery alone', () => {
  assert.equal(preferredBasemap('daylight', 'dark'), 'light');
  assert.equal(preferredBasemap('cartographer', 'light'), 'light');
  assert.equal(preferredBasemap('field', 'dark'), 'light');
  assert.equal(preferredBasemap('analyst', 'light'), 'dark');
  assert.equal(preferredBasemap('terminal', 'dark'), 'dark');
  assert.equal(preferredBasemap('daylight', 'wayback'), 'wayback');
  assert.equal(preferredBasemap('analyst', 'daily'), 'daily');
});

test('every theme class has a block of variables in the stylesheets', () => {
  const css = read('../public/themes.css') + read('../public/theme-command.css');
  for (const className of Object.values(themeClasses)) assert.match(css, new RegExp(`:root\\.${className}\\{`), className);
});

function runBoot(stored, { blocked = false } = {}) {
  const root = fakeRoot();
  const meta = { content: '#10151a', setAttribute(name, value) { this[name] = value; } };
  const window = {
    get localStorage() {
      if (blocked) throw new Error('SecurityError');
      return memoryStorage(stored == null ? {} : { [themeStorageKey]: stored });
    }
  };
  const document = { documentElement: root, querySelector: selector => (selector === 'meta[name="theme-color"]' ? meta : null) };
  vm.runInNewContext(read('../public/theme-boot.js'), { window, document });
  return { classes: [...root.classes], color: meta.content };
}

test('the boot script applies the same class and bar color as theme.js for every stored value', () => {
  const values = [...themes, 'default', 'night-ops', ' Terminal ', 'garbage', '', null];
  for (const value of values) {
    const theme = parseTheme(value);
    const root = fakeRoot();
    applyTheme(root, theme);
    assert.deepEqual(runBoot(value), { classes: [...root.classes], color: themeInfo(theme).color }, `stored ${JSON.stringify(value)}`);
  }
  assert.deepEqual(runBoot('daylight', { blocked: true }), { classes: ['theme-analyst'], color: themeInfo('analyst').color });
});

test('the page loads the boot script in the head as a file, which the CSP allows', () => {
  const html = read('../public/index.html');
  const head = html.slice(0, html.indexOf('</head>'));
  assert.match(head, /<script src="\/theme-boot\.js"><\/script>/);
  assert.ok(head.indexOf('theme-boot.js') < head.indexOf('/styles.css'));
  assert.match(head, /<link rel="stylesheet" href="\/themes\.css">/);
});

test('the Theme menu marks the current theme as the checked radio item', () => {
  const element = () => {
    const attributes = {};
    return {
      attributes, dataset: {}, style: { setProperty() {} }, children: [],
      setAttribute(name, value) { attributes[name] = String(value); },
      getAttribute(name) { return attributes[name] ?? null; },
      append(...nodes) { this.children.push(...nodes); },
      addEventListener() {}
    };
  };
  globalThis.document = { createElement: element, querySelector: () => null };
  globalThis.window = { addEventListener() {} };
  const summary = element();
  const root = { classList: { toggle() {} } };
  try {
    const picker = createThemePicker({ menu: { querySelector: () => summary }, options: element(), root, storage: memoryStorage({ [themeStorageKey]: 'field' }) });
    assert.ok(picker.buttons.every(button => button.getAttribute('role') === 'menuitemradio'));
    assert.deepEqual(picker.buttons.filter(button => button.getAttribute('aria-checked') === 'true').map(button => button.dataset.theme), ['field']);
    assert.ok(picker.buttons.every(button => button.getAttribute('aria-pressed') === null), 'aria-pressed does not belong on a radio item');
    picker.set('terminal');
    assert.deepEqual(picker.buttons.filter(button => button.getAttribute('aria-checked') === 'true').map(button => button.dataset.theme), ['terminal']);
    assert.equal(summary.getAttribute('aria-label'), 'Theme: Terminal');
  } finally {
    delete globalThis.document;
    delete globalThis.window;
  }
  const css = read('../public/themes.css');
  assert.match(css, /\.theme-option\[aria-checked=true\]\{/);
  assert.ok(!css.includes('.theme-option[aria-pressed'), 'the checked style follows aria-checked');
});
