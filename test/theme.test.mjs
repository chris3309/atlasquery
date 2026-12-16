import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTheme, defaultTheme, parseTheme, readTheme, themeButtonState, themeStorageKey, toggleTheme, writeTheme } from '../public/theme.js';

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
    classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name), on) }
  };
}

test('stores the preference under an atlas-query key and defaults to the current theme', () => {
  assert.equal(themeStorageKey, 'atlas-query-theme');
  assert.equal(defaultTheme, 'default');
});

test('parses only known theme names and falls back to the default', () => {
  assert.equal(parseTheme('command'), 'command');
  assert.equal(parseTheme(' Command \n'), 'command');
  assert.equal(parseTheme('default'), 'default');
  for (const value of [null, undefined, '', 'on', 'true', '"command"', '{"theme":"command"}', 'commandcenter', 'light', 1, {}, ['command']]) {
    assert.equal(parseTheme(value), 'default', `value ${JSON.stringify(value)}`);
  }
});

test('reads the stored theme, and the default when storage is empty, broken or missing', () => {
  assert.equal(readTheme(memoryStorage({ [themeStorageKey]: 'command' })), 'command');
  assert.equal(readTheme(memoryStorage({ [themeStorageKey]: 'garbage' })), 'default');
  assert.equal(readTheme(memoryStorage()), 'default');
  assert.equal(readTheme(throwing), 'default');
  assert.equal(readTheme(null), 'default');
  assert.equal(readTheme(undefined), 'default');
});

test('writes the command theme and clears the key for the default theme', () => {
  const storage = memoryStorage();
  assert.equal(writeTheme(storage, 'command'), true);
  assert.equal(storage.data.get(themeStorageKey), 'command');
  assert.equal(readTheme(storage), 'command');
  assert.equal(writeTheme(storage, 'default'), true);
  assert.equal(storage.data.has(themeStorageKey), false);
  assert.equal(writeTheme(storage, 'nonsense'), true);
  assert.equal(storage.data.has(themeStorageKey), false);
});

test('reports a failed write instead of throwing', () => {
  assert.equal(writeTheme(throwing, 'command'), false);
  assert.equal(writeTheme(null, 'command'), false);
});

test('toggles between the two themes, treating unknown values as the default', () => {
  assert.equal(toggleTheme('default'), 'command');
  assert.equal(toggleTheme('command'), 'default');
  assert.equal(toggleTheme('whatever'), 'command');
});

test('applies one class to the root element and removes it again', () => {
  const root = fakeRoot('other');
  assert.equal(applyTheme(root, 'command'), 'command');
  assert.deepEqual([...root.classes].sort(), ['other', 'theme-command']);
  assert.equal(applyTheme(root, 'default'), 'default');
  assert.deepEqual([...root.classes], ['other']);
  assert.equal(applyTheme(root, 'bogus'), 'default');
  assert.deepEqual([...root.classes], ['other']);
});

test('describes the header button state', () => {
  assert.deepEqual(themeButtonState('command'), { pressed: 'true', title: 'Command center theme: on' });
  assert.deepEqual(themeButtonState('default'), { pressed: 'false', title: 'Command center theme: off' });
  assert.deepEqual(themeButtonState(null), { pressed: 'false', title: 'Command center theme: off' });
});
