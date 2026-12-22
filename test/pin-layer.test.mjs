import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { clickToolClasses, livePoint } from '../public/pin-layer.js';
import { wantsFrame } from '../public/pin-style.js';

test('the animation loop keeps going only while something moves or an on-screen pin pulses', () => {
  // Nothing selected and nothing settling: idle.
  assert.equal(wantsFrame({}), false);
  // Reveal or hover fade still moving.
  assert.equal(wantsFrame({ settling: true }), true);
  // An on-screen selection pulses.
  assert.equal(wantsFrame({ pulseOnScreen: true }), true);
  // A selection that is off screen, removed from the map or absent does not keep the loop alive.
  assert.equal(wantsFrame({ pulseOnScreen: false }), false);
  // Reduced motion draws a still ring, so the pulse needs no frames.
  assert.equal(wantsFrame({ pulseOnScreen: true, reduced: true }), false);
  assert.equal(wantsFrame({ settling: true, reduced: true }), true);
  // A hidden tab or an animated zoom stops everything; a visibility change or zoomend restarts it.
  assert.equal(wantsFrame({ pulseOnScreen: true, hidden: true }), false);
  assert.equal(wantsFrame({ settling: true, hidden: true }), false);
  assert.equal(wantsFrame({ pulseOnScreen: true, zooming: true }), false);
  assert.equal(wantsFrame({ settling: true, zooming: true }), false);
});

function fakeMap() {
  const onMap = new Set();
  return {
    onMap,
    hasLayer: layer => onMap.has(layer),
    latLngToContainerPoint: ({ lat, lng }) => ({ x: lng * 10, y: -lat * 10 })
  };
}

function fakeLayer(lat, lng) {
  let latlng = { lat, lng };
  return { getLatLng: () => latlng, setLatLng: next => { latlng = next; } };
}

test('pins are drawn only while their hit layer is on the map, at its current position', () => {
  const map = fakeMap();
  const layer = fakeLayer(1, 2);
  // Not on the map (never added, or taken off by clustering): no pin.
  assert.equal(livePoint(map, layer), null);
  map.onMap.add(layer);
  assert.deepEqual(livePoint(map, layer), { x: 20, y: -10 });
  // Moved (spiderfy, cluster tween): the pin moves with it, with no cached position.
  layer.setLatLng({ lat: 3, lng: 4 });
  assert.deepEqual(livePoint(map, layer), { x: 40, y: -30 });
  map.onMap.delete(layer);
  assert.equal(livePoint(map, layer), null);
});

test('while a click-placing map tool is on, the results canvas lets clicks through', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const layer = await readFile(new URL('../public/pin-layer.js', import.meta.url), 'utf8');
  // Leaflet names the pane element leaflet-<name>-pane.
  assert.match(layer, /const shapePaneName = 'atlas-results';/);
  for (const name of clickToolClasses) {
    assert.ok(css.includes(`#map.${name} .leaflet-atlas-results-pane canvas`), `${name} rule missing`);
  }
  assert.match(css, /\.leaflet-atlas-results-pane canvas\{pointer-events:none\}/);
  // The tools toggle exactly these classes on the map container.
  for (const [file, name] of [['measure-tool.js', 'measure-active'], ['sun-tool.js', 'sun-active'], ['sight.js', 'sight-active'], ['range-rings-tool.js', 'range-active']]) {
    const source = await readFile(new URL(`../public/${file}`, import.meta.url), 'utf8');
    assert.ok(source.includes(`classList.toggle('${name}'`), `${file} toggles ${name}`);
  }
});
