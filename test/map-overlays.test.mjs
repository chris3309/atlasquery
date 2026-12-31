import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
// The declarations of the rules whose selector contains `selector`, joined.
const rulesFor = selector => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, selectors]) => selectors.includes(selector))
  .map(([, , body]) => body)
  .join(';');

test('the Skyline panorama strip lifts what sits along the bottom of the map', () => {
  assert.match(css, /\.map-panel\{[^}]*--skyline-lift:0px/);
  assert.match(css, /\.map-panel\.skyline-open\{--skyline-lift:var\(--skyline-height\)\}/);
  // The date bars, the overview map, the camera readout, Compare's bar and the warning move up by the
  // strip's height on top of the timeline's lift; the timeline moves up by the strip alone.
  for (const overlay of ['.map-bars', '.minimap', '.flight-hud', '.compare-bar', '.map-alert']) {
    assert.match(rulesFor(overlay), /translate:0 calc\(-1 \* \(var\(--timeline-lift\) \+ var\(--skyline-lift\)\)\)/, overlay);
  }
  assert.match(rulesFor('.map-panel .timeline'), /translate:0 calc\(-1 \* var\(--skyline-lift\)\)/);
  // The coordinate display and Leaflet's controls clear the strip by their own bottom offsets instead.
  assert.match(css, /\.map-panel\.skyline-open \.leaflet-bottom\{bottom:var\(--skyline-height\)\}/);
  assert.match(css, /\.map-panel\.skyline-open \.coord-hud,\.map-panel\.skyline-open \.map-coords\{bottom:calc\(var\(--skyline-height\) \+ 12px\)\}/);
});
