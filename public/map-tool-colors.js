// Colors for the map tools that draw with JavaScript: the measure tool, line of sight and its viewshed,
// sun and shadows, the network tracer, the radar sweep and the marked point. Each theme sets them as
// --map-tool-* custom properties (styles.css for Classic and Command center, themes.css for the
// rest). readMapToolColors turns what the stylesheet holds into #rrggbb values and falls back to
// Classic's color, one by one, for anything missing or unreadable. mapToolColors is the live palette
// the tools read when they draw; app.js refreshes it on a theme change, then calls each tool's
// retheme(), the same way pins follow the theme. Everything else here is pure and tested in Node.

// Which custom property holds each color.
export const mapToolProperties = Object.freeze({
  line: '--map-tool-line', // measure path and area, sun arrow
  accent: '--map-tool-accent', // marked point, radar sweep
  ok: '--map-tool-ok', // the visible part of a sight line and the viewshed's ground in view
  blocked: '--map-tool-blocked', // the hidden part of a sight line (also dashed)
  shadow: '--map-tool-shadow', // sun tool shadow line
  trace: '--map-tool-trace', // network trace glow and station rings
  traceCore: '--map-tool-trace-core', // network trace center line
  traceFresh: '--map-tool-trace-fresh', // the newest trace step while it grows
  halo: '--map-tool-halo', // casing drawn under lines, so they read on any basemap or imagery
  hidden: '--map-tool-hidden' // viewshed shade over ground that is out of view
});

export const mapToolColorNames = Object.freeze(Object.keys(mapToolProperties));

// Classic's colors: the ones every tool used before themes reached them.
export const classicMapToolColors = Object.freeze({
  line: '#ffd37a',
  accent: '#5ce4c8',
  ok: '#5ce4c8',
  blocked: '#ff7a6b',
  shadow: '#b9a6ff',
  trace: '#a98bff',
  traceCore: '#efe8ff',
  traceFresh: '#ffffff',
  halo: '#05090b',
  hidden: '#060a0e'
});

const byte = value => Math.max(0, Math.min(255, Math.round(value)));

// Reads #rgb, #rrggbb or rgb()/rgba() (commas or spaces) into [r, g, b], or null for anything else.
export function parseColor(value) {
  const text = String(value ?? '').trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map(digit => digit + digit).join('') : hex[1];
    return [0, 2, 4].map(offset => parseInt(digits.slice(offset, offset + 2), 16));
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*[\d.]+%?)?\s*\)$/.exec(text);
  if (!rgb) return null;
  const channels = rgb.slice(1, 4).map(Number);
  return channels.every(channel => Number.isFinite(channel) && channel <= 255) ? channels.map(byte) : null;
}

export function toHex(rgb) {
  return `#${rgb.map(channel => byte(channel).toString(16).padStart(2, '0')).join('')}`;
}

// A color as #rrggbb, or the fallback when it can't be read.
export function normalizeColor(value, fallback = null) {
  const rgb = parseColor(value);
  return rgb ? toHex(rgb) : fallback;
}

// The full palette from read(property), which returns the stylesheet's text for a custom property.
// A missing, unreadable or throwing read keeps that color's fallback.
export function readMapToolColors(read, fallback = classicMapToolColors) {
  const colors = {};
  for (const [name, property] of Object.entries(mapToolProperties)) {
    let value = null;
    try {
      value = read?.(property);
    } catch {
      value = null;
    }
    colors[name] = normalizeColor(value, fallback[name]);
  }
  return colors;
}

// The live palette. Tools read it each time they draw.
export const mapToolColors = { ...classicMapToolColors };

// Replaces the live palette; with no colors it returns to Classic. Returns a copy.
export function setMapToolColors(colors = null) {
  Object.assign(mapToolColors, classicMapToolColors);
  if (colors) {
    for (const name of mapToolColorNames) mapToolColors[name] = normalizeColor(colors[name], classicMapToolColors[name]);
  }
  return { ...mapToolColors };
}

// Reads the active theme's colors from the page's root element into the live palette.
export function applyMapToolTheme(root = globalThis.document?.documentElement) {
  if (!root || typeof globalThis.getComputedStyle !== 'function') return setMapToolColors(null);
  const style = globalThis.getComputedStyle(root);
  return setMapToolColors(readMapToolColors(property => style.getPropertyValue(property)));
}

export function rgbaString(color, alpha) {
  const [r, g, b] = parseColor(color) ?? [0, 0, 0];
  const a = Math.max(0, Math.min(1, Number(alpha) || 0));
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
}

// [r, g, b, a] with a from 0 to 255, for canvas pixels.
export function rgbaBytes(color, alpha) {
  return [...(parseColor(color) ?? [0, 0, 0]), byte(alpha)];
}

// WCAG relative luminance and contrast ratio, used by the tests to keep tool colors readable.
export function luminance(color) {
  const rgb = parseColor(color);
  if (!rgb) return null;
  const [r, g, b] = rgb.map(channel => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a, b) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

// The casing drawn under a tool's line: the halo color, a little wider, solid and never clickable,
// so a dashed line keeps its dashes and the line reads on dark tiles, light tiles and imagery alike.
export function casingStyle(style, colors = mapToolColors, { extra = 3, opacity = 0.6 } = {}) {
  return {
    color: colors.halo,
    weight: (Number(style?.weight) || 2) + extra,
    opacity,
    lineCap: style?.lineCap ?? 'round',
    lineJoin: 'round',
    fill: false,
    interactive: false
  };
}

// The ring that marks a point (Go to, right-click on the map), and the halo under it.
export function markedPointStyle(colors = mapToolColors) {
  return { radius: 7, color: colors.accent, weight: 2, opacity: 0.95, fillColor: colors.accent, fillOpacity: 0.14, interactive: false };
}

export function markedPointHalo(colors = mapToolColors) {
  return { radius: 7, color: colors.halo, weight: 5, opacity: 0.55, fill: false, interactive: false };
}
