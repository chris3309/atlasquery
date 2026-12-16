import { densityGrid, heatPixels, heatPreference, heatRadius, heatRamp, heatStops, heatStorageKey } from './heatmap.js';

const paneName = 'atlas-heat';

function savedPreference() {
  try {
    return heatPreference(localStorage.getItem(heatStorageKey));
  } catch {
    return false;
  }
}

function savePreference(on) {
  try {
    localStorage.setItem(heatStorageKey, on ? 'on' : 'off');
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the toggle still works for this visit.
  }
}

// A Leaflet layer that draws result density on one canvas in its own pane, under the result
// markers so they stay clickable. It redraws after each pan or zoom, and Leaflet hides it while a
// zoom animates.
function heatLayerClass() {
  return L.Layer.extend({
    initialize() {
      this._points = [];
      this._ramp = heatRamp();
      this._frame = 0;
    },
    onAdd(map) {
      if (!map.getPane(paneName)) {
        const pane = map.createPane(paneName);
        pane.style.zIndex = 390;
        pane.style.pointerEvents = 'none';
      }
      this._canvas = L.DomUtil.create('canvas', 'atlas-heat leaflet-zoom-hide', map.getPane(paneName));
      this._canvas.setAttribute('aria-hidden', 'true');
      this._buffer = document.createElement('canvas');
      map.on('moveend viewreset resize', this._schedule, this);
      this._draw();
    },
    onRemove(map) {
      map.off('moveend viewreset resize', this._schedule, this);
      cancelAnimationFrame(this._frame);
      this._canvas.remove();
      this._canvas = null;
    },
    setPoints(points) {
      this._points = points;
      if (this._map) this._schedule();
    },
    _schedule() {
      cancelAnimationFrame(this._frame);
      this._frame = requestAnimationFrame(() => this._draw());
    },
    _draw() {
      const map = this._map;
      const canvas = this._canvas;
      if (!map || !canvas) return;
      const size = map.getSize();
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(size.x * ratio));
      canvas.height = Math.max(1, Math.round(size.y * ratio));
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;
      L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
      const context = canvas.getContext('2d');
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
      if (!this._points.length) return;

      const radius = heatRadius(map.getZoom());
      const projected = this._points.map(([lat, lon]) => map.latLngToContainerPoint([lat, lon]));
      const grid = densityGrid(projected, { width: size.x, height: size.y, radius, cell: 4 });
      if (!grid.max) return;
      this._buffer.width = grid.cols;
      this._buffer.height = grid.rows;
      this._buffer.getContext('2d').putImageData(new ImageData(heatPixels(grid, this._ramp), grid.cols, grid.rows), 0, 0);

      const width = grid.cols * grid.cell;
      const height = grid.rows * grid.cell;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      // Additive glow: a blurred halo first, then the sharp density added on top of it, so dense
      // clusters burn toward white while sparse results keep a soft ember.
      context.globalCompositeOperation = 'lighter';
      if ('filter' in context) {
        context.filter = `blur(${Math.round(radius * .6)}px)`;
        context.globalAlpha = .8;
        context.drawImage(this._buffer, grid.originX, grid.originY, width, height);
        context.filter = 'none';
      }
      context.globalAlpha = .9;
      context.drawImage(this._buffer, grid.originX, grid.originY, width, height);
      context.globalAlpha = 1;
      context.globalCompositeOperation = 'source-over';
    }
  });
}

function legendControl() {
  const control = L.control({ position: 'bottomright' });
  control.onAdd = () => {
    const box = L.DomUtil.create('div', 'heat-legend');
    const title = L.DomUtil.create('div', 'heat-legend-title', box);
    const bar = L.DomUtil.create('div', 'heat-legend-bar', box);
    bar.style.background = `linear-gradient(90deg, ${heatStops.map(([stop, [r, g, b, a]]) => `rgba(${r}, ${g}, ${b}, ${(Math.max(a, 40) / 255).toFixed(2)}) ${Math.round(stop * 100)}%`).join(', ')})`;
    const scale = L.DomUtil.create('div', 'heat-legend-scale', box);
    L.DomUtil.create('span', '', scale).textContent = 'Fewer';
    L.DomUtil.create('span', '', scale).textContent = 'More';
    control.title = title;
    L.DomEvent.disableClickPropagation(box);
    return box;
  };
  return control;
}

// Wires the heatmap toggle button. `points` returns [lat, lon] pairs for the current results;
// call refresh() whenever the results change.
export function createResultsHeat({ map, toggle, points, notify = () => {} }) {
  const HeatLayer = heatLayerClass();
  const layer = new HeatLayer();
  const legend = legendControl();
  const container = map.getContainer();
  let on = false;

  function refresh() {
    if (!on) return;
    const list = points();
    layer.setPoints(list);
    if (list.length) {
      if (!legend.getContainer()?.parentNode) legend.addTo(map);
      legend.title.textContent = `Heatmap of ${list.length.toLocaleString()} result${list.length === 1 ? '' : 's'}`;
    } else {
      legend.remove();
    }
  }

  function set(next, { announce = false } = {}) {
    on = next;
    toggle.setAttribute('aria-pressed', String(on));
    toggle.title = on ? 'Hide results heatmap' : 'Show results heatmap';
    container.classList.toggle('heat-on', on);
    if (on) {
      layer.addTo(map);
      refresh();
    } else {
      layer.remove();
      legend.remove();
    }
    if (announce) {
      savePreference(on);
      const count = on ? points().length : 0;
      notify(!on ? 'Heatmap off' : count ? 'Heatmap on: brighter means more results close together' : 'Heatmap on. Run a query to see where results cluster.');
    }
  }

  toggle.addEventListener('click', () => set(!on, { announce: true }));
  set(savedPreference());
  // set(on) is for a shared link: it changes the view without saving the preference.
  return { refresh, set: next => set(Boolean(next)), get on() { return on; } };
}
