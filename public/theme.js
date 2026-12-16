// Visual theme preference: the default look, or the "command center" HUD look.
// The command theme is one class on <html> (see theme-command.css), so switching never touches
// layout. These functions are pure apart from the storage and element passed in, and are tested
// in Node; createThemeToggle wires the header button.

export const themeStorageKey = 'atlas-query-theme';
export const themes = Object.freeze(['default', 'command']);
export const defaultTheme = 'default';
export const themeClasses = Object.freeze({ command: 'theme-command' });

// Reads a stored value safely: anything that isn't a known theme name, including null, numbers,
// JSON leftovers or a value from an older version, falls back to the default theme.
export function parseTheme(stored) {
  if (typeof stored !== 'string') return defaultTheme;
  const name = stored.trim().toLowerCase();
  return themes.includes(name) ? name : defaultTheme;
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

export function toggleTheme(theme) {
  return parseTheme(theme) === 'command' ? defaultTheme : 'command';
}

// Sets exactly one theme class on the root element and removes the others.
export function applyTheme(root, theme) {
  const name = parseTheme(theme);
  for (const [key, className] of Object.entries(themeClasses)) root.classList.toggle(className, key === name);
  return name;
}

export function themeButtonState(theme) {
  const on = parseTheme(theme) === 'command';
  return {
    pressed: on ? 'true' : 'false',
    title: on ? 'Command center theme: on' : 'Command center theme: off'
  };
}

function safeStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

// Applies the saved theme to <html> and makes the button switch it. Also follows a change made
// in another tab of the same browser.
export function createThemeToggle({ button, root = document.documentElement, storage = safeStorage() }) {
  let theme = applyTheme(root, readTheme(storage));
  const render = () => {
    const state = themeButtonState(theme);
    button.setAttribute('aria-pressed', state.pressed);
    button.title = state.title;
  };
  const set = next => {
    theme = applyTheme(root, next);
    render();
  };
  render();
  button.addEventListener('click', () => {
    set(toggleTheme(theme));
    writeTheme(storage, theme);
  });
  window.addEventListener('storage', event => {
    if (event.key === themeStorageKey || event.key === null) set(readTheme(storage));
  });
  return { get theme() { return theme; }, set };
}
