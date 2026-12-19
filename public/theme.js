// Color themes. Each theme is one class on <html> (see themes.css and theme-command.css) that only
// changes colors and fonts, so switching never moves anything. Classic, the original teal look, is
// the stylesheet's own :root and has no class. theme-boot.js applies the saved theme before the
// first paint with its own copy of the names and colors (theme.test.mjs checks the two agree).
// These functions are pure apart from the storage and elements passed in, and are tested in Node;
// createThemePicker wires the Theme menu in the header.

export const themeStorageKey = 'atlas-query-theme';

// tone says which street basemap suits the theme; color is the browser bar color (meta theme-color);
// background and accent draw the swatch in the menu.
export const themeList = Object.freeze([
  { id: 'analyst', label: 'Analyst', tone: 'dark', color: '#17191d', background: '#121417', accent: '#86b1ff' },
  { id: 'daylight', label: 'Daylight', tone: 'light', color: '#ffffff', background: '#f3f5f7', accent: '#1f5bd6' },
  { id: 'field', label: 'Field', tone: 'light', color: '#ffffff', background: '#ffffff', accent: '#ffd21f' },
  { id: 'terminal', label: 'Terminal', tone: 'dark', color: '#041009', background: '#030a05', accent: '#3dff7a' },
  { id: 'nightops', label: 'Night ops', tone: 'dark', color: '#100708', background: '#0b0506', accent: '#ff5a47' },
  { id: 'cartographer', label: 'Cartographer', tone: 'light', color: '#f7f2e7', background: '#eee6d6', accent: '#1d6e77' },
  { id: 'classic', label: 'Classic', tone: 'dark', color: '#10151a', background: '#0f1419', accent: '#5ce4c8' },
  { id: 'command', label: 'Command center', tone: 'dark', color: '#0b1116', background: '#0a0f13', accent: '#5ce4c8' }
].map(Object.freeze));

export const themes = Object.freeze(themeList.map(theme => theme.id));
export const defaultTheme = 'analyst';
export const themeClasses = Object.freeze(Object.fromEntries(themes.filter(id => id !== 'classic').map(id => [id, `theme-${id}`])));
// Before themes, 'default' named what is now Classic.
export const themeAliases = Object.freeze({ default: 'classic', 'night-ops': 'nightops' });

// Reads a stored value safely: anything that isn't a known theme name, including null, numbers or
// JSON leftovers, falls back to the default theme.
export function parseTheme(stored) {
  if (typeof stored !== 'string') return defaultTheme;
  const name = stored.trim().toLowerCase();
  const known = themeAliases[name] ?? name;
  return themes.includes(known) ? known : defaultTheme;
}

export function themeInfo(theme) {
  const name = parseTheme(theme);
  return themeList.find(entry => entry.id === name);
}

// Storage can be missing or throw (private mode, blocked site data); the default theme is used then.
export function readTheme(storage) {
  try {
    return parseTheme(storage?.getItem(themeStorageKey));
  } catch {
    return defaultTheme;
  }
}

// Saves the theme and reports whether it was kept. The default theme removes the key, so a
// browser that never switched and one that switched back store nothing.
export function writeTheme(storage, theme) {
  const name = parseTheme(theme);
  try {
    if (!storage) return false;
    if (name === defaultTheme) storage.removeItem(themeStorageKey);
    else storage.setItem(themeStorageKey, name);
    return true;
  } catch {
    return false;
  }
}

// Sets exactly one theme class on the root element and removes the others.
export function applyTheme(root, theme) {
  const name = parseTheme(theme);
  for (const [key, className] of Object.entries(themeClasses)) root.classList.toggle(className, key === name);
  return name;
}

// The street basemap that suits a theme. Imagery is left alone: only a street basemap follows the theme.
export function preferredBasemap(theme, current) {
  if (current !== 'dark' && current !== 'light') return current;
  return themeInfo(theme).tone === 'light' ? 'light' : 'dark';
}

function safeStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

// The theme saved in this browser, for code that runs before the Theme menu is set up.
export function readSavedTheme() {
  return readTheme(safeStorage());
}

function setMetaColor(theme) {
  const meta = globalThis.document?.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', themeInfo(theme).color);
}

// Fills the Theme menu, applies the saved theme to <html> and switches it on a pick. Also follows a
// change made in another tab of the same browser. onChange runs after every switch, not at start.
export function createThemePicker({ menu, options, root = document.documentElement, storage = safeStorage(), onChange = () => {} }) {
  let theme = applyTheme(root, readTheme(storage));
  setMetaColor(theme);
  const summary = menu.querySelector('summary');
  const buttons = themeList.map(entry => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'theme-option';
    // A radio item in the Theme menu: aria-checked names the current theme to screen readers.
    button.setAttribute('role', 'menuitemradio');
    button.dataset.theme = entry.id;
    const swatch = document.createElement('span');
    swatch.className = 'theme-swatch';
    swatch.setAttribute('aria-hidden', 'true');
    swatch.style.setProperty('--swatch-bg', entry.background);
    swatch.style.setProperty('--swatch-accent', entry.accent);
    button.append(swatch, entry.label);
    options.append(button);
    return button;
  });
  const render = () => {
    for (const button of buttons) button.setAttribute('aria-checked', String(button.dataset.theme === theme));
    // The summary names the current theme, for its tooltip and for screen readers.
    summary?.setAttribute('title', `Theme: ${themeInfo(theme).label}`);
    summary?.setAttribute('aria-label', `Theme: ${themeInfo(theme).label}`);
  };
  const set = next => {
    const previous = theme;
    theme = applyTheme(root, next);
    setMetaColor(theme);
    render();
    if (theme !== previous) onChange(theme, previous);
  };
  render();
  // Closing the menu and moving focus is left to the menu's own wiring (createDisclosureMenu in app.js).
  options.addEventListener('click', event => {
    const button = event.target.closest('.theme-option');
    if (!button) return;
    set(button.dataset.theme);
    writeTheme(storage, theme);
  });
  window.addEventListener('storage', event => {
    if (event.key === themeStorageKey || event.key === null) set(readTheme(storage));
  });
  return { get theme() { return theme; }, buttons, set };
}
