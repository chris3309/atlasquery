import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  applyMapToolTheme, casingStyle, classicMapToolColors, contrastRatio, luminance, mapToolColorNames, mapToolColors, mapToolProperties,
  markedPointHalo, markedPointStyle, normalizeColor, parseColor, readMapToolColors, rgbaBytes, rgbaString, setMapToolColors
} from '../public/map-tool-colors.js';
import { themeList } from '../public/theme.js';
import { sightLineStyle, viewshedPalette } from '../public/sight.js';
import { computeViewshed, viewshedPixels } from '../public/terrain.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const strokes = ['line', 'accent', 'ok', 'blocked', 'shadow', 'trace', 'traceCore'];

// The declarations of one rule, by its exact selector, as a map of property to value.
function declarations(css, selector) {
  const start = css.indexOf(`${selector}{`);
  assert.ok(start >= 0, `${selector} not found`);
  const body = css.slice(start + selector.length + 1, css.indexOf('}', start));
  return new Map(body.split(';').map(part => part.trim()).filter(Boolean).map(part => {
    const colon = part.indexOf(':');
    return [part.slice(0, colon).trim(), part.slice(colon + 1).trim()];
  }));
}

// Each theme's map tool colors as the stylesheets define them: Classic and Command center from
// styles.css's :root (theme-command.css doesn't set any), the rest from their own block.
function themeColors() {
  const root = declarations(read('../public/styles.css'), ':root');
  const themes = read('../public/themes.css');
  return Object.fromEntries(themeList.map(theme => {
    const block = theme.id === 'classic' || theme.id === 'command' ? root : declarations(themes, `:root.theme-${theme.id}`);
    return [theme.id, { tone: theme.tone, block, colors: readMapToolColors(property => block.get(property), {}) }];
  }));
}

test('parses hex and rgb colors and refuses anything else', () => {
  assert.deepEqual(parseColor('#5ce4c8'), [92, 228, 200]);
  assert.deepEqual(parseColor('  #FFF '), [255, 255, 255]);
  assert.deepEqual(parseColor('rgb(1, 2, 3)'), [1, 2, 3]);
  assert.deepEqual(parseColor('rgba(10,20,30,.5)'), [10, 20, 30]);
  assert.deepEqual(parseColor('rgb(10 20 30 / 50%)'), [10, 20, 30]);
  for (const value of [null, undefined, '', 'teal', '#12345', '#1234567', 'rgb(300, 0, 0)', 'var(--accent)', 'color-mix(in srgb,red,blue)', 42, {}]) {
    assert.equal(parseColor(value), null, JSON.stringify(value));
  }
  assert.equal(normalizeColor('#ABC'), '#aabbcc');
  assert.equal(normalizeColor('rgb(255, 0, 16)'), '#ff0010');
  assert.equal(normalizeColor('nope', '#000000'), '#000000');
  assert.equal(normalizeColor('nope'), null);
});

test('reads every color from the stylesheet and falls back one by one to Classic', () => {
  assert.deepEqual(mapToolColorNames, Object.keys(classicMapToolColors));
  const values = { '--map-tool-line': ' #102030 ', '--map-tool-ok': 'rgb(1, 2, 3)', '--map-tool-blocked': 'garbage' };
  const colors = readMapToolColors(property => values[property] ?? '');
  assert.equal(colors.line, '#102030');
  assert.equal(colors.ok, '#010203');
  assert.equal(colors.blocked, classicMapToolColors.blocked);
  assert.equal(colors.halo, classicMapToolColors.halo);
  assert.deepEqual(readMapToolColors(() => { throw new Error('no style'); }), { ...classicMapToolColors });
  assert.deepEqual(readMapToolColors(null), { ...classicMapToolColors });
});

test('keeps one live palette that a theme change replaces and an empty call resets', () => {
  const next = setMapToolColors({ ...classicMapToolColors, line: '#123456', ok: 'bad' });
  assert.equal(next.line, '#123456');
  assert.equal(mapToolColors.line, '#123456');
  assert.equal(mapToolColors.ok, classicMapToolColors.ok, 'an unreadable color keeps Classic');
  next.line = '#ffffff';
  assert.equal(mapToolColors.line, '#123456', 'the returned palette is a copy');
  setMapToolColors(null);
  assert.deepEqual({ ...mapToolColors }, { ...classicMapToolColors });
  // Outside a browser there is no stylesheet to read, so the palette stays Classic.
  assert.deepEqual(applyMapToolTheme(undefined), { ...classicMapToolColors });
});

test('reads the palette from the computed style of the root element', () => {
  const saved = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ getPropertyValue: property => (property === '--map-tool-accent' ? ' #86b1ff' : '') });
  try {
    assert.equal(applyMapToolTheme({}).accent, '#86b1ff');
    assert.equal(mapToolColors.accent, '#86b1ff');
    assert.equal(mapToolColors.line, classicMapToolColors.line);
  } finally {
    globalThis.getComputedStyle = saved;
    setMapToolColors(null);
  }
});

test('turns colors into canvas strings and pixels', () => {
  assert.equal(rgbaString('#a98bff', 0.85), 'rgba(169, 139, 255, 0.85)');
  assert.equal(rgbaString('#a98bff', 3), 'rgba(169, 139, 255, 1)');
  assert.equal(rgbaString('nope', 0.5), 'rgba(0, 0, 0, 0.5)');
  assert.deepEqual(rgbaBytes('#5ce4c8', 118), [92, 228, 200, 118]);
  assert.deepEqual(rgbaBytes('#000000', 999), [0, 0, 0, 255]);
});

test('cases a line in the halo color, wider, solid and never clickable', () => {
  const colors = { ...classicMapToolColors, halo: '#ffffff' };
  const casing = casingStyle({ color: '#000000', weight: 3, dashArray: '6 6', lineCap: 'butt', interactive: true }, colors);
  assert.equal(casing.color, '#ffffff');
  assert.equal(casing.weight, 6);
  assert.equal(casing.dashArray, undefined, 'the casing stays solid so the dashes show against it');
  assert.equal(casing.lineCap, 'butt');
  assert.equal(casing.fill, false);
  assert.equal(casing.interactive, false);
  assert.equal(casingStyle({}, colors, { extra: 2, opacity: 0.3 }).weight, 4);
  assert.equal(markedPointStyle(colors).color, colors.accent);
  assert.equal(markedPointStyle(colors).fillColor, colors.accent);
  assert.equal(markedPointHalo(colors).color, '#ffffff');
  assert.ok(markedPointHalo(colors).weight > markedPointStyle(colors).weight);
});

test('every theme defines every map tool color as a plain hex value', () => {
  const css = read('../public/themes.css') + read('../public/theme-command.css');
  assert.doesNotMatch(read('../public/theme-command.css'), /--map-tool-/, 'Command center keeps Classic\'s map tool colors');
  for (const [id, { block, colors }] of Object.entries(themeColors())) {
    for (const [name, property] of Object.entries(mapToolProperties)) {
      assert.match(block.get(property) ?? '', /^#[0-9a-f]{6}$/, `${id} ${property}`);
      assert.ok(colors[name], `${id} ${name}`);
    }
  }
  assert.ok(css.includes('--map-tool-line'));
});

test('Classic\'s stylesheet colors are the ones the tools used before themes', () => {
  assert.deepEqual(themeColors().classic.colors, { ...classicMapToolColors });
  assert.deepEqual(viewshedPalette(classicMapToolColors), { visible: [92, 228, 200, 118], hidden: [6, 10, 14, 128] });
});

test('tool lines stand out from their casing in every theme, and the casing matches the theme tone', () => {
  for (const [id, { tone, colors }] of Object.entries(themeColors())) {
    assert.equal(luminance(colors.halo) > 0.5, tone === 'light', `${id} halo should be ${tone === 'light' ? 'light' : 'dark'}`);
    for (const name of strokes) {
      assert.ok(contrastRatio(colors[name], colors.halo) >= 3, `${id} ${name} on its casing: ${contrastRatio(colors[name], colors.halo).toFixed(2)}`);
    }
    assert.notEqual(colors.ok, colors.blocked, `${id} visible and blocked differ`);
    assert.notEqual(colors.line, colors.shadow, `${id} sun arrow and shadow differ`);
  }
});

test('visible and blocked sight lines differ in lightness and dash, not hue alone, in Field and Night ops', () => {
  const themes = themeColors();
  for (const id of ['field', 'nightops']) {
    const { colors } = themes[id];
    assert.ok(contrastRatio(colors.ok, colors.blocked) >= 2, `${id}: ${contrastRatio(colors.ok, colors.blocked).toFixed(2)}`);
  }
  for (const { colors } of Object.values(themes)) {
    assert.equal(sightLineStyle('visible', colors).dashArray, undefined);
    assert.equal(sightLineStyle('blocked', colors).dashArray, '6 6');
    assert.equal(sightLineStyle('visible', colors).color, colors.ok);
    assert.equal(sightLineStyle('blocked', colors).color, colors.blocked);
  }
});

test('the viewshed shades ground in the theme colors', () => {
  const grid = { width: 21, height: 21, metersPerPixel: 10, elevations: new Float32Array(21 * 21), zoom: 14, originX: 0, originY: 0 };
  const view = computeViewshed(grid, { observerX: 10.5, observerY: 10.5, radius: 50, observerHeight: 2, targetHeight: 0 });
  const width = view.crop.x1 - view.crop.x0;
  const center = ((10 - view.crop.y0) * width + 10 - view.crop.x0) * 4;
  const palette = viewshedPalette({ ...classicMapToolColors, ok: '#0b6fa0', hidden: '#16202b' });
  assert.deepEqual(palette, { visible: [11, 111, 160, 118], hidden: [22, 32, 43, 128] });
  const pixels = viewshedPixels(view, grid.width, palette);
  assert.deepEqual([...pixels.slice(center, center + 4)], [11, 111, 160, 118]);
});

test('the map tools take their colors from the shared palette, not fixed values', () => {
  for (const file of ['measure-tool.js', 'sight.js', 'sun-tool.js', 'network-trace-layer.js', 'radar-sweep.js', 'coordinate-hud.js', 'goto-box.js']) {
    const source = read(`../public/${file}`);
    assert.match(source, /from '\.\/map-tool-colors\.js'/, file);
    assert.doesNotMatch(source, /#5ce4c8|#ffd37a|#ff7a6b|#b9a6ff|#a98bff|#efe8ff|rgba\(169, 139, 255/i, file);
  }
  const app = read('../public/app.js');
  assert.match(app, /applyMapToolTheme\(document\.documentElement\)/);
  assert.match(app, /for \(const tool of \[measure, sight, sun, tracer, coordinateHud\]\) tool\?\.retheme\?\.\(\)/);
  // Station markers on the map follow the theme through the stylesheet.
  const css = read('../public/styles.css');
  assert.match(css, /\.trace-station\{[^}]*var\(--map-tool-trace\)/);
});
