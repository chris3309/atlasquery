// Pure styling and motion rules for result pins, lines and areas: colors by time machine change, brightness by
// clue fit, the staggered reveal schedule, the selection pulse and the legend entries. pin-layer.js draws them.
import { changeLabels, changeOrder } from './time-machine.js';

export const pinPalette = {
  accent: '#5ce4c8',
  added: '#7be38f',
  removed: '#ff7a6b',
  changed: '#ffc857',
  unchanged: '#8aa0ad',
  // Clue fit ramp: a dim teal for a poor fit up to a near-white teal for the best fit.
  dim: '#2f7a6c',
  bright: '#c8fff2'
};

const classicPalette = Object.freeze({ ...pinPalette });
const hexPattern = /^#[0-9a-f]{6}$/i;

// Recolors pins for a color theme (see theme.js). With no colors it restores the original palette.
// Otherwise pins take the theme's pin color, changes take its ok, danger, warn and muted colors, and
// the clue fit ramp runs from the pin color toward the background (poor fit) and toward the text
// color (best fit). A color that isn't #rrggbb keeps the original one. Pins already drawn keep their
// old colors until pin-layer.js's retheme().
export function setPinPalette(colors = null) {
  Object.assign(pinPalette, classicPalette);
  if (!colors) return { ...pinPalette };
  const pick = (name, fallback) => {
    const value = String(colors[name] ?? '').trim();
    return hexPattern.test(value) ? value.toLowerCase() : fallback;
  };
  const accent = pick('pin', classicPalette.accent);
  Object.assign(pinPalette, {
    accent,
    added: pick('ok', classicPalette.added),
    removed: pick('danger', classicPalette.removed),
    changed: pick('warn', classicPalette.changed),
    unchanged: pick('muted', classicPalette.unchanged),
    dim: mixColor(accent, pick('background', '#0f1419'), 0.55),
    bright: mixColor(accent, pick('text', '#ffffff'), 0.6)
  });
  return { ...pinPalette };
}

export const legendStorageKey = 'atlas-query-pin-legend';
export const pulsePeriod = 1800;
// Above this many lines and areas the canvas glow (a shadow blur per shape) is skipped to keep panning smooth.
export const shapeGlowLimit = 1500;

const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
const round = (value, places = 3) => Math.round(value * 10 ** places) / 10 ** places;

function parseHex(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex));
  if (!match) throw new Error(`Not a #rrggbb color: ${hex}`);
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

// Blends two #rrggbb colors; t = 0 gives a, t = 1 gives b.
export function mixColor(a, b, t) {
  const from = parseHex(a);
  const to = parseHex(b);
  const amount = clamp(Number.isFinite(t) ? t : 0);
  return `#${from.map((channel, index) => Math.round(channel + (to[index] - channel) * amount).toString(16).padStart(2, '0')).join('')}`;
}

export function rgba(hex, alpha) {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${round(clamp(alpha), 3)})`;
}

// Clue fit (0 to 100) as a brightness level from 0 to 1, in eighths so pins share a few cached sprites.
// A result without a score in a ranked search counts as the dimmest.
export function fitLevel(score) {
  if (!Number.isFinite(score)) return 0;
  return Math.round(clamp(score / 100) * 8) / 8;
}

function look({ change, score, ranked = false } = {}) {
  const known = Object.hasOwn(changeOrder, change ?? '') ? change : null;
  const level = ranked ? fitLevel(score) : 1;
  const color = known ? pinPalette[known] : ranked ? mixColor(pinPalette.dim, pinPalette.bright, level) : pinPalette.accent;
  let brightness = ranked ? 0.45 + 0.55 * level : 1;
  if (known === 'unchanged') brightness *= 0.55;
  return { change: known, level, color, brightness };
}

// How a point result is drawn: a solid core with a soft halo of the same color. `state` is
// 'base' or 'hover'; hovering lifts the pin, larger and with a brighter halo.
export function pinStyle(options = {}, state = 'base') {
  const { change, level, color, brightness } = look(options);
  const radius = options.ranked ? 3.4 + 1.6 * level : 4.2;
  const style = {
    color,
    radius,
    halo: radius * 3,
    coreAlpha: 0.35 + 0.6 * brightness,
    haloAlpha: 0.12 + 0.38 * brightness,
    dashed: change === 'removed'
  };
  if (state === 'hover') {
    style.radius = radius * 1.5;
    style.halo = radius * 4.4;
    style.coreAlpha = 1;
    style.haloAlpha = Math.min(0.85, style.haloAlpha * 1.7);
  }
  for (const key of ['radius', 'halo', 'coreAlpha', 'haloAlpha']) style[key] = round(style[key]);
  style.key = [style.color, style.radius, style.halo, style.coreAlpha, style.haloAlpha, style.dashed ? 'd' : 's'].join('|');
  return style;
}

// Leaflet path options for a line or area, with `glow` and `glowColor` read by the glowing canvas renderer.
// `state` is 'base', 'hover' or 'selected'.
export function shapeStyle(options = {}, state = 'base', { glow = true } = {}) {
  const { change, color, brightness } = look(options);
  const faint = change === 'unchanged';
  const style = {
    color,
    weight: 2.2,
    opacity: round(0.5 + 0.5 * brightness),
    fillColor: color,
    fillOpacity: round(faint ? 0.06 : 0.08 + 0.12 * brightness),
    dashArray: change === 'removed' ? '5 5' : null,
    glow: glow ? 6 : 0,
    glowColor: rgba(color, 0.55 * brightness + 0.1)
  };
  if (state === 'hover' || state === 'selected') {
    const hover = state === 'hover';
    style.weight = hover ? 3.6 : 3.2;
    style.opacity = 1;
    style.fillOpacity = round(style.fillOpacity + (hover ? 0.12 : 0.08));
    style.glow = glow ? (hover ? 14 : 10) : 0;
    style.glowColor = rgba(color, 0.9);
  }
  return style;
}

// cubic-bezier(x1, y1, x2, y2) as a function of time from 0 to 1, like the CSS timing function.
export function cubicBezier(x1, y1, x2, y2) {
  const curve = (a, b, t) => 3 * a * (1 - t) ** 2 * t + 3 * b * (1 - t) * t ** 2 + t ** 3;
  const slope = (a, b, t) => 3 * a * (1 - t) ** 2 + 6 * (b - a) * (1 - t) * t + 3 * (1 - b) * t ** 2;
  return time => {
    const x = clamp(time);
    if (x === 0 || x === 1) return x;
    let t = x;
    for (let step = 0; step < 8; step++) {
      const error = curve(x1, x2, t) - x;
      if (Math.abs(error) < 1e-6) break;
      const d = slope(x1, x2, t);
      if (Math.abs(d) < 1e-6) break;
      t = clamp(t - error / d);
    }
    // Bisection finishes the rare cases where Newton's method stalls.
    let low = 0;
    let high = 1;
    for (let step = 0; step < 30 && Math.abs(curve(x1, x2, t) - x) > 1e-6; step++) {
      if (curve(x1, x2, t) < x) low = t; else high = t;
      t = (low + high) / 2;
    }
    return curve(y1, y2, t);
  };
}

export const easeOut = cubicBezier(0.2, 0.8, 0.2, 1);

// Ease out with a small overshoot (about 5%), so a pin pops into place.
export function popOut(t) {
  if (!(t > 0)) return 0;
  if (t >= 1) return 1;
  const x = t - 1;
  return 1 + 2.2 * x ** 3 + 1.2 * x ** 2;
}

// When each pin starts and how long it takes to appear. `distances` are the pins' screen distances from
// the map center; pins off screen (a non-finite distance) and pins past the first `cap` appear at once.
// The rest ripple outward from the center, at most `maxStep` ms apart and within `spread` ms in all.
export function staggerSchedule(distances, { cap = 300, maxStep = 24, spread = 540, duration = 420, reduced = false } = {}) {
  const schedule = Array.from({ length: distances.length }, () => ({ delay: 0, duration: 0 }));
  if (reduced || cap <= 0) return schedule;
  const order = [...distances.keys()]
    .filter(index => Number.isFinite(distances[index]))
    .sort((a, b) => distances[a] - distances[b] || a - b)
    .slice(0, cap);
  const step = order.length > 1 ? Math.min(maxStep, spread / (order.length - 1)) : 0;
  order.forEach((index, rank) => { schedule[index] = { delay: Math.round(rank * step), duration }; });
  return schedule;
}

// The time when the last pin of a schedule has fully appeared.
export function revealLength(schedule) {
  return schedule.reduce((longest, item) => Math.max(longest, item.duration > 0 ? item.delay + item.duration : 0), 0);
}

// A pin's scale and opacity `elapsed` ms after the results arrived.
export function revealAt(elapsed, { delay = 0, duration = 0 } = {}) {
  if (!(duration > 0)) return { scale: 1, alpha: 1 };
  const t = clamp((elapsed - delay) / duration);
  if (t === 0) return { scale: 0, alpha: 0 };
  return { scale: round(0.3 + 0.7 * popOut(t), 4), alpha: round(easeOut(clamp(t * 1.6)), 4) };
}

// The selected pin's two expanding rings at `time` ms, half a period apart. Each grows from the pin
// outward and fades. With reduced motion there is one still ring.
export function pulseRings(time, { radius = 4.2, period = pulsePeriod, reduced = false } = {}) {
  if (reduced) return [{ radius: round(radius + 4), alpha: 0.75 }];
  return [0, 0.5].map(offset => {
    const progress = ((time / period + offset) % 1 + 1) % 1;
    return { radius: round(radius + 3 + 15 * easeOut(progress)), alpha: round(0.75 * (1 - progress) ** 1.5) };
  });
}

// Whether the pin layer's animation loop asks for another frame. The reveal and the hover fade run to their
// end; the selection pulse runs only while a selected pin is drawn on screen, the tab is visible and motion
// is allowed. Nothing runs during an animated zoom or in a hidden tab. Whatever can change the answer (a pan,
// a zoom, a hit layer added, removed or moved, the tab showing again, a new selection) requests a frame.
export function wantsFrame({ zooming = false, hidden = false, settling = false, pulseOnScreen = false, reduced = false } = {}) {
  if (zooming || hidden) return false;
  return settling || (pulseOnScreen && !reduced);
}

// Moves `current` toward `target` by `elapsed` / `duration`, for the hover lift.
export function approach(current, target, elapsed, duration) {
  if (!(duration > 0)) return target;
  const step = elapsed / duration;
  return current < target ? Math.min(target, current + step) : Math.max(target, current - step);
}

// Rows for the map legend while results are color coded: one swatch per time machine change present, in
// table order with counts, and a brightness ramp when results have a clue fit. Empty when nothing is coded.
export function legendEntries({ changes = [], ranked = false } = {}) {
  const counts = new Map();
  for (const change of changes) {
    if (Object.hasOwn(changeOrder, change ?? '')) counts.set(change, (counts.get(change) ?? 0) + 1);
  }
  const entries = [...counts.keys()]
    .sort((a, b) => changeOrder[a] - changeOrder[b])
    .map(change => ({ kind: 'swatch', key: change, label: changeLabels[change], color: pinPalette[change], count: counts.get(change) }));
  if (ranked) entries.push({ kind: 'ramp', key: 'fit', label: 'Clue fit', low: 'Low', high: 'High', from: pinPalette.dim, to: pinPalette.bright });
  return entries;
}

// The legend starts folded to its small toggle; only a saved 'open' opens it.
export function legendOpen(saved) {
  return saved === 'open';
}
