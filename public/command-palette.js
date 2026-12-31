// Command palette: Ctrl+K / Cmd+K opens a searchable list of workspace actions.
// Each action runs by clicking an existing control, so the app logic stays in one place.
// The scoring and filtering functions are pure and tested in Node; createCommandPalette wires the DOM.

export const paletteActions = [
  { id: 'run', title: 'Run query', group: 'Query', icon: 'i-play', target: '#run', keywords: 'execute search overpass go start' },
  { id: 'generate', title: 'Generate query', group: 'Query', icon: 'i-spark', target: '#generate', keywords: 'assistant ai describe prompt write' },
  { id: 'example-cafes', title: 'Load example: Cafés', group: 'Examples', icon: 'i-coffee', target: '[data-example="cafes"]', keywords: 'coffee shop sample' },
  { id: 'example-parks', title: 'Load example: Parks', group: 'Examples', icon: 'i-tree', target: '[data-example="parks"]', keywords: 'green trees leisure sample' },
  { id: 'example-cycleways', title: 'Load example: Cycleways', group: 'Examples', icon: 'i-bike', target: '[data-example="cycleways"]', keywords: 'bike bicycle cycling lanes sample' },
  { id: 'mode-query', title: 'Switch to Query mode', group: 'Mode', icon: 'i-code', target: '#mode-query', keywords: 'overpass editor workspace' },
  { id: 'mode-clues', title: 'Switch to Where was this taken?', group: 'Mode', icon: 'i-image', target: '#mode-clues', keywords: 'photo clues geolocate image picture landmarks' },
  { id: 'basemap-dark', title: 'Basemap: Dark', group: 'Basemap', icon: 'i-layers', target: '[data-basemap="dark"]', keywords: 'map style layer theme night' },
  { id: 'basemap-light', title: 'Basemap: Light', group: 'Basemap', icon: 'i-layers', target: '[data-basemap="light"]', keywords: 'map style layer theme day' },
  { id: 'basemap-wayback', title: 'Basemap: Satellite (Wayback)', group: 'Basemap', icon: 'i-layers', target: '[data-basemap="wayback"]', keywords: 'map style layer esri imagery aerial history dated' },
  { id: 'basemap-daily', title: 'Basemap: Daily satellite', group: 'Basemap', icon: 'i-layers', target: '[data-basemap="daily"]', keywords: 'map style layer nasa gibs modis viirs imagery day weather clouds snow smoke' },
  { id: 'terrain-3d', title: 'Open 3D terrain view', group: 'Map', icon: 'i-layers', target: '#terrain-3d-toggle', keywords: 'tilt pitch elevation relief mountains orbit' },
  { id: 'sight', title: 'Toggle line of sight', group: 'Map', icon: 'i-eye', target: '#sight-toggle', keywords: 'viewshed visibility terrain eye observer' },
  { id: 'skyline', title: 'Skyline panorama', group: 'Map', icon: 'i-skyline', target: '#skyline-toggle', keywords: 'horizon mountains peaks ridge silhouette 360 view photo match geolocate summit sunrise' },
  { id: 'goto', title: 'Go to coordinates', group: 'Map', icon: 'i-search', target: '#goto-toggle', keywords: 'jump navigate latitude longitude lat lng dms mgrs utm plus code google maps openstreetmap link paste' },
  { id: 'fire', title: 'Fire hotspots', group: 'Map', icon: 'i-flame', target: '#fire-toggle', keywords: 'wildfire burning nasa firms viirs modis thermal anomaly overlay' },
  { id: 'heat', title: 'Results heatmap', group: 'Map', icon: 'i-heat', target: '#heat-toggle', keywords: 'density clusters hotspots glow' },
  { id: 'measure', title: 'Measure distance and area', group: 'Map', icon: 'i-ruler', target: '#measure-toggle', keywords: 'ruler distance area length bearing perimeter' },
  { id: 'reach', title: 'Travel-time area', group: 'Map', icon: 'i-reach', target: '#reach-toggle', keywords: 'isochrone walk walking bike cycle drive driving minutes reachable within reach catchment' },
  { id: 'trace', title: 'Trace network from selected result', group: 'Map', icon: 'i-network', target: '#trace-selected', keywords: 'follow connected power line grid substation pipeline railway river waterway tracer' },
  { id: 'sun', title: 'Sun and shadows', group: 'Map', icon: 'i-sun', target: '#sun-toggle', keywords: 'shadow solar sunrise sunset azimuth elevation time of day' },
  { id: 'range', title: 'Range rings and bearing line', group: 'Map', icon: 'i-range', target: '#range-toggle', keywords: 'distance circles radius radii bearing cone azimuth direction estimate from point' },
  { id: 'overlay', title: 'Overlay files (GeoJSON, KML, GPX)', group: 'Map', icon: 'i-overlay', target: '#overlay-toggle', keywords: 'open import load layer kml gpx geojson track route waypoints google earth my maps gps logger reference' },
  { id: 'coord-format', title: 'Switch coordinate format', group: 'Map', icon: 'i-target', target: '[data-hud="format"]', keywords: 'decimal degrees dms mgrs plus code open location code olc lat lng latitude longitude' },
  { id: 'coord-copy', title: 'Copy coordinates', group: 'Map', icon: 'i-copy', target: '[data-hud="copy"]', keywords: 'clipboard lat lng latitude longitude marked point map center' },
  { id: 'compare', title: 'Compare imagery', group: 'Map', icon: 'i-compare', target: '#compare-toggle', keywords: 'swipe split before after change wayback side by side' },
  { id: 'timeline', title: 'Toggle timeline', group: 'Map', icon: 'i-history', target: '#timeline-toggle', keywords: 'time machine scrubber date slider past' },
  { id: 'clusters', title: 'Toggle pin clusters', group: 'Map', icon: 'i-cluster', target: '#cluster-toggle', keywords: 'group nearby pins markers badges' },
  { id: 'cinema', title: 'Toggle cinematic camera', group: 'Map', icon: 'i-film', target: '#cinema-toggle', keywords: 'fly over orbit movie hud' },
  { id: 'radar', title: 'Toggle radar sweep', group: 'Map', icon: 'i-radar', target: '#radar-toggle', keywords: 'animation searching effect scan' },
  { id: 'map-tools', title: 'Open map tools', group: 'Map', icon: 'i-tools', target: '#map-tools-toggle', keywords: 'menu toolbar buttons' },
  { id: 'fit', title: 'Fit results on map', group: 'Map', icon: 'i-target', target: '#fit-map', keywords: 'zoom bounds results' },
  { id: 'locate', title: 'Locate me', group: 'Map', icon: 'i-locate', target: '#locate-me', keywords: 'my location gps position where am i' },
  { id: 'copy-link', title: 'Copy query link', group: 'Share', icon: 'i-link', target: '#copy-link', keywords: 'share url permalink' },
  { id: 'copy-query', title: 'Copy query', group: 'Share', icon: 'i-copy', target: '#copy-query', keywords: 'clipboard overpass ql text' },
  { id: 'turbo', title: 'Open in Overpass Turbo', group: 'Share', icon: 'i-map', target: '#open-turbo', keywords: 'turbo overpass-turbo external new tab' },
  { id: 'export-geojson', title: 'Export GeoJSON', group: 'Export', icon: 'i-download', target: '#export', keywords: 'download features file json' },
  { id: 'export-csv', title: 'Export CSV', group: 'Export', icon: 'i-download', target: '#export-csv', keywords: 'download spreadsheet table excel file' },
  { id: 'export-kml', title: 'Export KML', group: 'Export', icon: 'i-download', target: '#export-kml', keywords: 'download google earth placemarks xml file' },
  { id: 'export-gpx', title: 'Export GPX', group: 'Export', icon: 'i-download', target: '#export-gpx', keywords: 'download gps garmin waypoints navigation xml file' },
  { id: 'theme', title: 'Change theme', group: 'App', icon: 'i-hud', target: '#theme-menu-toggle', keywords: 'color colour look style appearance light dark mode daylight analyst field terminal night ops cartographer classic command center hud' },
  { id: 'history', title: 'Open history', group: 'App', icon: 'i-history', target: '#history-button', keywords: 'recent past previous queries' },
  { id: 'help', title: 'Open help', group: 'App', icon: 'i-help', target: '#help-button', keywords: 'docs guide how to instructions' }
];

const SCORE = { match: 16, consecutive: 18, wordStart: 14, firstChar: 10, gap: 2, leading: 0.5 };

// Fold a string one character at a time so match positions still point into the original text.
// "Cafés" folds to "cafes" and keeps a map from each folded character to its source index.
// A character starts a word after a space or punctuation, or at a lower-to-upper case change ("GeoJSON").
function fold(text) {
  const source = [...String(text)];
  const chars = [];
  const index = [];
  const starts = [];
  source.forEach((char, position) => {
    const previous = source[position - 1];
    const start = position === 0 || !/[\p{L}\p{N}]/u.test(previous) || (/\p{Lu}/u.test(char) && /\p{Ll}/u.test(previous));
    [...char.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()].forEach((part, offset) => {
      chars.push(part);
      index.push(position);
      starts.push(start && offset === 0);
    });
  });
  return { chars, index, starts };
}

// Score how well `needle` matches `haystack` as an in-order subsequence.
// Returns { score, positions } with positions as character indices in haystack, or null when it does not match.
// Consecutive characters, word starts and an early first match score higher; gaps cost a little.
export function fuzzyScore(needle, haystack) {
  const q = fold(needle).chars.filter(char => !/\s/.test(char));
  const text = fold(haystack);
  const t = text.chars;
  const m = q.length;
  const n = t.length;
  if (!m) return { score: 0, positions: [] };
  if (m > n) return null;

  // best[i][j]: best score with q[i] matched at t[j]; from[i][j]: where q[i-1] was matched.
  const best = Array.from({ length: m }, () => new Float64Array(n).fill(-Infinity));
  const from = Array.from({ length: m }, () => new Int32Array(n).fill(-1));
  for (let i = 0; i < m; i++) {
    let run = -Infinity;
    let runAt = -1;
    for (let j = i; j < n; j++) {
      // Non-adjacent predecessors k <= j - 2, each paying a gap penalty of (j - k - 1).
      if (i > 0 && j >= 2) {
        const k = j - 2;
        const value = best[i - 1][k] + SCORE.gap * (k + 1);
        if (value > run) { run = value; runAt = k; }
      }
      if (t[j] !== q[i]) continue;
      const bonus = SCORE.match + (text.starts[j] ? SCORE.wordStart : 0);
      if (i === 0) {
        best[i][j] = bonus + (j === 0 ? SCORE.firstChar : 0) - SCORE.leading * j;
        continue;
      }
      let value = -Infinity;
      let origin = -1;
      if (best[i - 1][j - 1] > -Infinity) {
        value = best[i - 1][j - 1] + SCORE.consecutive;
        origin = j - 1;
      }
      if (run > -Infinity && run - SCORE.gap * j > value) {
        value = run - SCORE.gap * j;
        origin = runAt;
      }
      if (origin < 0) continue;
      best[i][j] = value + bonus;
      from[i][j] = origin;
    }
  }

  let end = -1;
  let score = -Infinity;
  for (let j = 0; j < n; j++) {
    if (best[m - 1][j] > score) { score = best[m - 1][j]; end = j; }
  }
  if (end < 0) return null;
  const positions = [];
  for (let i = m - 1, j = end; i >= 0; j = from[i][j], i--) positions.push(text.index[j]);
  positions.reverse();
  return { score: score - n * 0.1, positions: [...new Set(positions)] };
}

// Filter and rank actions for a typed query. Every whitespace-separated word must match the title,
// or failing that the group or keywords (which score lower and are not highlighted).
// An empty query keeps the given order. Returns [{ action, score, positions }].
export function filterActions(actions, query) {
  const words = String(query ?? '').trim().split(/\s+/).filter(Boolean);
  const ranked = [];
  actions.forEach((action, order) => {
    let score = 0;
    const positions = new Set();
    for (const word of words) {
      const title = fuzzyScore(word, action.title);
      const extra = fuzzyScore(word, `${action.group ?? ''} ${action.keywords ?? ''}`);
      const extraScore = extra ? extra.score * 0.6 : -Infinity;
      if (title && title.score >= extraScore) {
        score += title.score;
        for (const position of title.positions) positions.add(position);
      } else if (extra) {
        score += extraScore;
      } else {
        return;
      }
    }
    ranked.push({ action, score, positions: [...positions].sort((a, b) => a - b), order });
  });
  if (words.length) ranked.sort((a, b) => b.score - a.score || a.order - b.order);
  return ranked.map(({ action, score, positions }) => ({ action, score, positions }));
}

// Split text into runs of matched and unmatched characters for highlighting with textContent.
export function highlightSegments(text, positions = []) {
  const marked = new Set(positions);
  const segments = [];
  [...String(text)].forEach((char, index) => {
    const match = marked.has(index);
    const last = segments[segments.length - 1];
    if (last && last.match === match) last.text += char;
    else segments.push({ text: char, match });
  });
  return segments;
}

// Move the active row by `step`, wrapping around and skipping disabled rows.
// Returns -1 when no row is enabled.
export function moveActive(items, index, step) {
  const count = items.length;
  if (!count) return -1;
  let next = index;
  for (let tries = 0; tries < count; tries++) {
    next = ((next + step) % count + count) % count;
    if (!items[next].disabled) return next;
  }
  return -1;
}

// The first enabled row, or -1.
export function firstEnabled(items) {
  return items.findIndex(item => !item.disabled);
}

export function isPaletteShortcut(event) {
  return String(event.key).toLowerCase() === 'k' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
}

export function shortcutLabels(isMac) {
  return isMac ? { palette: '⌘K', run: '⌘ ↵' } : { palette: 'Ctrl K', run: 'Ctrl ↵' };
}

const svgNs = 'http://www.w3.org/2000/svg';

function icon(name) {
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(svgNs, 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
  return svg;
}

function span(className, text) {
  const node = document.createElement('span');
  node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// Wire the palette to a <dialog> that holds an input, a listbox and a status line.
export function createCommandPalette({ dialog, button, actions = paletteActions, isBlocked = () => false }) {
  const input = dialog.querySelector('[data-palette="input"]');
  const list = dialog.querySelector('[data-palette="list"]');
  const empty = dialog.querySelector('[data-palette="empty"]');
  const status = dialog.querySelector('[data-palette="status"]');
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const labels = shortcutLabels(isMac);
  const buttonKbd = button?.querySelector('kbd');
  if (buttonKbd) buttonKbd.textContent = labels.palette;
  for (const chip of dialog.querySelectorAll('[data-palette="shortcut"]')) chip.textContent = labels.palette;

  let rows = [];
  let active = -1;
  let returnFocus = null;

  const targetOf = action => document.querySelector(action.target);
  const stateOf = action => {
    const target = targetOf(action);
    return {
      disabled: !target || target.disabled || target.closest('[hidden]') !== null,
      on: target?.getAttribute('aria-pressed') === 'true'
    };
  };

  function setActive(index, scroll = true) {
    active = index;
    rows.forEach((row, position) => row.element.setAttribute('aria-selected', String(position === index)));
    const row = rows[index];
    if (row) {
      input.setAttribute('aria-activedescendant', row.element.id);
      if (scroll) row.element.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function render() {
    const results = filterActions(actions, input.value);
    rows = results.map(({ action, positions }) => {
      const state = stateOf(action);
      const element = document.createElement('li');
      element.id = `palette-option-${action.id}`;
      element.setAttribute('role', 'option');
      element.className = 'palette-option';
      if (state.disabled) element.setAttribute('aria-disabled', 'true');
      const title = span('palette-title');
      for (const segment of highlightSegments(action.title, positions)) {
        if (segment.match) {
          const mark = document.createElement('mark');
          mark.textContent = segment.text;
          title.append(mark);
        } else {
          title.append(segment.text);
        }
      }
      const meta = span('palette-meta');
      if (state.on) meta.append(span('palette-state', action.group === 'Map' ? 'On' : 'Current'));
      if (state.disabled) meta.append(span('palette-state muted', 'Unavailable'));
      if (action.id === 'run') meta.append(span('palette-chip', labels.run));
      meta.append(span('palette-group', action.group));
      element.append(span('palette-icon'), title, meta);
      element.firstChild.append(icon(action.icon));
      element.addEventListener('pointermove', () => {
        const index = rows.findIndex(row => row.element === element);
        if (index !== active && !state.disabled) setActive(index, false);
      });
      element.addEventListener('mousedown', event => event.preventDefault());
      element.addEventListener('click', () => {
        if (!state.disabled) runAction(action);
      });
      return { action, element, disabled: state.disabled };
    });
    list.replaceChildren(...rows.map(row => row.element));
    rows.forEach((row, index) => row.element.style.setProperty('--row', String(index)));
    empty.hidden = rows.length > 0;
    input.setAttribute('aria-expanded', String(rows.length > 0));
    const count = rows.filter(row => !row.disabled).length;
    status.textContent = rows.length ? `${count} ${count === 1 ? 'action' : 'actions'}` : 'No matching actions';
    setActive(firstEnabled(rows));
  }

  function open() {
    if (dialog.open || isBlocked()) return;
    returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : document.body;
    input.value = '';
    // Rows fade in one after another when the palette opens, not on every keystroke.
    list.classList.add('is-opening');
    render();
    dialog.showModal();
    input.focus();
  }

  // Return focus to whatever had it before the palette opened, or to the header button if that is gone.
  function restoreFocus() {
    const previous = returnFocus;
    returnFocus = null;
    if (previous === document.body) return;
    const target = previous?.isConnected ? previous : button;
    target?.focus({ preventScroll: true });
  }

  function close() {
    if (!dialog.open) return;
    dialog.close();
    restoreFocus();
  }

  function runAction(action) {
    const target = targetOf(action);
    close();
    if (target && !target.disabled) target.click();
  }

  input.addEventListener('input', () => {
    list.classList.remove('is-opening');
    render();
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(moveActive(rows, active, event.key === 'ArrowDown' ? 1 : -1));
    } else if ((event.key === 'Home' && event.ctrlKey) || event.key === 'PageUp') {
      event.preventDefault();
      setActive(firstEnabled(rows));
    } else if ((event.key === 'End' && event.ctrlKey) || event.key === 'PageDown') {
      event.preventDefault();
      setActive(moveActive(rows, 0, -1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      if (rows[active] && !rows[active].disabled) runAction(rows[active].action);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Tab') {
      // The input is the only focusable element; rows are reached with the arrow keys.
      event.preventDefault();
    }
  });
  // Keep focus inside the palette while it is open.
  dialog.addEventListener('focusin', event => {
    if (event.target !== input) input.focus();
  });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener('close', () => {
    if (returnFocus) restoreFocus();
  });
  dialog.addEventListener('click', event => {
    if (event.target === dialog) close();
  });
  button?.addEventListener('click', open);
  document.addEventListener('keydown', event => {
    if (!isPaletteShortcut(event)) return;
    if (!dialog.open && isBlocked()) return;
    event.preventDefault();
    if (dialog.open) close();
    else open();
  });

  return { open, close, render };
}
