import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { filterActions, paletteActions } from '../public/command-palette.js';

const read = path => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');
const html = read('index.html');
const scripts = readdirSync(new URL('../public/', import.meta.url)).filter(name => name.endsWith('.js')).map(read).join('\n');
const top = query => filterActions(paletteActions, query)[0]?.action.id;
const camel = name => name.replace(/-(\w)/g, (_, char) => char.toUpperCase());

test('the palette reaches every basemap and the newer map tools', () => {
  const byId = Object.fromEntries(paletteActions.map(action => [action.id, action]));
  assert.equal(byId['basemap-daily'].target, '[data-basemap="daily"]');
  assert.equal(byId.fire.target, '#fire-toggle');
  assert.equal(byId.heat.target, '#heat-toggle');
  assert.equal(byId.measure.target, '#measure-toggle');
  assert.equal(byId.sun.target, '#sun-toggle');
  assert.equal(byId['coord-format'].target, '[data-hud="format"]');
  assert.equal(byId['coord-copy'].target, '[data-hud="copy"]');
  const basemaps = [...html.matchAll(/data-basemap="([\w-]+)"/g)].map(match => match[1]);
  for (const name of basemaps) assert.ok(paletteActions.some(action => action.target === `[data-basemap="${name}"]`), name);
});

test('typing a tool name finds that tool first', () => {
  assert.equal(top('daily'), 'basemap-daily');
  assert.equal(top('gibs'), 'basemap-daily');
  assert.equal(top('sat'), 'basemap-wayback');
  assert.equal(top('wayback'), 'basemap-wayback');
  assert.equal(top('compare'), 'compare');
  assert.equal(top('timeline'), 'timeline');
  assert.equal(top('radar'), 'radar');
  assert.equal(top('tools'), 'map-tools');
  assert.equal(top('fire'), 'fire');
  assert.equal(top('flame'), 'fire');
  assert.equal(top('fit'), 'fit');
  assert.equal(top('heat'), 'heat');
  assert.equal(top('measure'), 'measure');
  assert.equal(top('ruler'), 'measure');
  assert.equal(top('sun'), 'sun');
  assert.equal(top('shadow'), 'sun');
  assert.equal(top('mgrs'), 'coord-format');
  assert.equal(top('copy coord'), 'coord-copy');
  assert.equal(top('cpy lnk'), 'copy-link');
});

test('every palette target and icon exists in the page or is made by a module', () => {
  for (const action of paletteActions) {
    const id = action.target.match(/^#([\w-]+)$/)?.[1];
    if (id) {
      assert.ok(html.includes(`id="${id}"`), `${action.id}: #${id} is in index.html`);
    } else {
      const [, name, value] = action.target.match(/^\[data-([\w-]+)="([\w-]+)"\]$/);
      const inPage = html.includes(`data-${name}="${value}"`);
      const inScript = scripts.includes(`dataset.${camel(name)} = '${value}'`);
      assert.ok(inPage || inScript, `${action.id}: ${action.target} is in index.html or set by a module`);
    }
    assert.ok(html.includes(`<symbol id="${action.icon}"`), `${action.id}: icon ${action.icon} is defined`);
  }
});

test('the heatmap and fire hotspot buttons use different icons', () => {
  const symbol = name => html.match(new RegExp(`<symbol id="${name}"[^>]*>(.*?)</symbol>`))?.[1];
  assert.ok(symbol('i-heat') && symbol('i-flame'));
  assert.notEqual(symbol('i-heat'), symbol('i-flame'));
  assert.match(html, /id="heat-toggle"[^>]*>.*?<use href="#i-heat"\/>/);
  assert.match(html, /id="fire-toggle"[^>]*>.*?<use href="#i-flame"\/>/);
});

test('the fire, Wayback and Daily satellite bars share one stacking column', () => {
  const start = html.indexOf('<div class="map-bars">');
  assert.ok(start > 0, 'map-bars container exists');
  const ids = ['wayback-bar', 'fire-bar', 'gibs-bar'].map(id => html.indexOf(`id="${id}"`));
  for (const at of ids) assert.ok(at > start, 'bar sits inside the container');
  // The container closes after the last bar, before the next map control.
  const close = html.indexOf('</div>\n        </div>\n        <button class="view-button"', Math.max(...ids));
  assert.ok(close > Math.max(...ids), 'container closes after the last bar');
  const css = read('styles.css');
  for (const bar of ['wayback-bar', 'fire-bar']) {
    const rule = css.match(new RegExp(`\\n\\.${bar}\\{([^}]*)\\}`))?.[1] ?? '';
    assert.doesNotMatch(rule, /position:absolute/, `${bar} is laid out by the column, not placed on its own`);
  }
  assert.match(css, /\.map-bars\{position:absolute;[^}]*display:flex;flex-direction:column-reverse/);
});

test('the palette finds the coordinate format switch by plus code', async () => {
  const { filterActions, paletteActions } = await import('../public/command-palette.js');
  assert.equal(filterActions(paletteActions, 'plus code')[0].action.id, 'coord-format');
});
