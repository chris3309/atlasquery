// Map wiring for result pins, lines and areas. The styles, reveal schedule and legend rows come from
// pin-style.js. Lines and areas draw on one Leaflet canvas renderer that adds a glow under each stroke.
// Points get an invisible hit circle on that same canvas, for clicks, popups and hover, and are drawn
// on two canvases of their own in a pane above it: one for every pin and one for the hovered and
// selected pins. A single requestAnimationFrame loop runs only while something moves, so thousands of
// results cost one canvas each and no DOM nodes.
import { approach, legendEntries, legendOpen, legendStorageKey, pinStyle, pulseRings, revealAt, revealLength, shapeGlowLimit, shapeStyle, staggerSchedule, wantsFrame } from './pin-style.js';

// Map tools that place points with map clicks; while one is on, results let clicks through (see styles.css).
export const clickToolClasses = ['measure-active', 'sun-active', 'sight-active', 'range-active', 'skyline-active'];

// Where a point result's pin is drawn: at its hit layer's current position, and only while that hit layer is
// on the map. Anything that takes hit layers off the map or moves them (marker clustering, spiderfy, tweens)
// hides or moves the pins with them.
export function livePoint(map, layer) {
  if (!map.hasLayer(layer)) return null;
  return map.latLngToContainerPoint(layer.getLatLng());
}

const shapePaneName = 'atlas-results';
const pinPaneName = 'atlas-pins';
const hoverTime = 160;
const full = { scale: 1, alpha: 1 };

function motionReduced() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

function readLegendOpen() {
  try {
    return legendOpen(localStorage.getItem(legendStorageKey));
  } catch {
    return false;
  }
}

function saveLegendOpen(open) {
  try {
    localStorage.setItem(legendStorageKey, open ? 'open' : 'closed');
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the legend still folds for this visit.
  }
}

// Leaflet's canvas renderer, drawing a shadow blur in `glowColor` under each stroke (not under fills).
export function glowRenderer(options) {
  const GlowCanvas = L.Canvas.extend({
    _fillStroke(context, layer) {
      const style = layer.options;
      if (style.fill) {
        context.globalAlpha = style.fillOpacity;
        context.fillStyle = style.fillColor || style.color;
        context.fill(style.fillRule || 'evenodd');
      }
      if (style.stroke && style.weight !== 0) {
        if (context.setLineDash) context.setLineDash(style._dashArray || []);
        context.globalAlpha = style.opacity;
        context.lineWidth = style.weight;
        context.strokeStyle = style.color;
        context.lineCap = style.lineCap;
        context.lineJoin = style.lineJoin;
        if (style.glow > 0) {
          // Shadow blur ignores the canvas transform, so scale it for Leaflet's retina drawing.
          context.shadowBlur = style.glow * (L.Browser.retina ? 2 : 1);
          context.shadowColor = style.glowColor;
        }
        context.stroke();
        context.shadowBlur = 0;
        context.shadowColor = 'transparent';
      }
    }
  });
  return new GlowCanvas(options);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function createPinLayer({ map }) {
  const shapePane = map.createPane(shapePaneName);
  // Above the fire (350) and heatmap (390) panes and under other tools' shapes in the overlay pane (400).
  shapePane.style.zIndex = '395';
  const pinPane = map.createPane(pinPaneName);
  pinPane.style.zIndex = '396';
  pinPane.style.pointerEvents = 'none';
  const renderer = glowRenderer({ pane: shapePaneName, tolerance: 3 });
  const base = L.DomUtil.create('canvas', 'atlas-pins leaflet-zoom-animated', pinPane);
  const fx = L.DomUtil.create('canvas', 'atlas-pins leaflet-zoom-animated', pinPane);
  base.setAttribute('aria-hidden', 'true');
  fx.setAttribute('aria-hidden', 'true');
  const container = map.getContainer();
  const sprites = new Map();
  const tip = L.tooltip({ direction: 'top', offset: [0, -9], className: 'atlas-pin-tip', opacity: 1 });

  let pins = [];
  let pinsByKey = new Map();
  let shapes = new Map();
  let looks = new Map();
  let glow = true;
  let revealStart = 0;
  let revealTotal = 0;
  let hoverKey = null;
  let hoverPin = null;
  let fadingPin = null;
  let hoverMix = 0;
  let selectedKey = null;
  let baseDirty = true;
  let zooming = false;
  let frame = 0;
  let lastFrame = 0;
  let blank = false;
  let topLeft = map.containerPointToLatLng([0, 0]);

  function request() {
    if (!frame) frame = requestAnimationFrame(tick);
  }

  function sprite(style) {
    let found = sprites.get(style.key);
    if (found) return found;
    if (sprites.size > 160) sprites.clear();
    const ratio = 2;
    const half = Math.ceil(style.halo + 2);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = half * 2 * ratio;
    const context = canvas.getContext('2d');
    context.scale(ratio, ratio);
    const [r, g, b] = [1, 3, 5].map(index => parseInt(style.color.slice(index, index + 2), 16));
    const tint = alpha => `rgba(${r}, ${g}, ${b}, ${alpha})`;
    const halo = context.createRadialGradient(half, half, 0, half, half, style.halo);
    halo.addColorStop(0, tint(style.haloAlpha));
    halo.addColorStop(0.35, tint(style.haloAlpha * 0.5));
    halo.addColorStop(1, tint(0));
    context.fillStyle = halo;
    context.fillRect(0, 0, half * 2, half * 2);
    context.beginPath();
    context.arc(half, half, style.radius, 0, Math.PI * 2);
    context.fillStyle = tint(style.dashed ? style.coreAlpha * 0.4 : style.coreAlpha);
    context.fill();
    // A dark rim keeps the core crisp on the light and satellite basemaps.
    context.lineWidth = 1;
    context.strokeStyle = 'rgba(15, 20, 25, 0.8)';
    context.stroke();
    if (style.dashed) {
      context.beginPath();
      context.setLineDash([2.2, 2]);
      context.arc(half, half, style.radius + 2.2, 0, Math.PI * 2);
      context.lineWidth = 1.4;
      context.strokeStyle = tint(Math.min(1, style.coreAlpha + 0.1));
      context.stroke();
      context.setLineDash([]);
    } else {
      // A small highlight gives the core a lit, glassy look.
      context.beginPath();
      context.arc(half - style.radius * 0.3, half - style.radius * 0.3, style.radius * 0.38, 0, Math.PI * 2);
      context.fillStyle = `rgba(255, 255, 255, ${0.5 * style.coreAlpha})`;
      context.fill();
    }
    found = { canvas, half };
    sprites.set(style.key, found);
    return found;
  }

  function stamp(context, style, x, y, scale, alpha) {
    if (!(alpha > 0) || !(scale > 0)) return;
    const { canvas, half } = sprite(style);
    const size = half * scale;
    context.globalAlpha = Math.min(1, alpha);
    context.drawImage(canvas, x - size, y - size, size * 2, size * 2);
  }

  // Sizes a canvas to the map, pins it to the map's top-left corner and clears it.
  function place(canvas) {
    const size = map.getSize();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(size.x * ratio));
    const height = Math.max(1, Math.round(size.y * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;
    }
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
    const context = canvas.getContext('2d');
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, size.x, size.y);
    return { context, size };
  }

  function visible(point, size, margin) {
    return point.x > -margin && point.y > -margin && point.x < size.x + margin && point.y < size.y + margin;
  }

  function drawBase(now) {
    const { context, size } = place(base);
    topLeft = map.containerPointToLatLng([0, 0]);
    const elapsed = now - revealStart;
    const revealing = elapsed < revealTotal;
    // The heatmap reads better with the pins dimmed and their halos faint, as the markers were before.
    const dim = container.classList.contains('heat-on') ? 0.5 : 1;
    for (const pin of pins) {
      // Read from the hit layer at draw time, so pins follow whatever adds, removes or moves the hit layers.
      const point = livePoint(map, pin.layer);
      if (!point || !visible(point, size, pin.base.halo)) continue;
      const { scale, alpha } = revealing ? revealAt(elapsed, pin.timing) : full;
      stamp(context, pin.base, point.x, point.y, scale, alpha * dim);
    }
    context.globalAlpha = 1;
  }

  // Draws the selection pulse and the hover lift; returns whether a pulsing pin is on screen.
  function drawFx(now, elapsed) {
    const { context, size } = place(fx);
    const reduced = motionReduced();
    hoverMix = approach(hoverMix, hoverPin ? 1 : 0, elapsed, reduced ? 0 : hoverTime);
    if (!hoverPin && hoverMix === 0) fadingPin = null;
    let pulseOnScreen = false;
    for (const pin of pinsByKey.get(selectedKey) ?? []) {
      const point = livePoint(map, pin.layer);
      if (!point || !visible(point, size, 40)) continue;
      pulseOnScreen = true;
      context.lineWidth = 1.6;
      context.strokeStyle = pin.base.color;
      context.shadowColor = pin.base.color;
      context.shadowBlur = 8;
      for (const ring of pulseRings(now, { radius: pin.base.radius, reduced })) {
        context.globalAlpha = ring.alpha;
        context.beginPath();
        context.arc(point.x, point.y, ring.radius, 0, Math.PI * 2);
        context.stroke();
      }
      context.shadowBlur = 0;
      stamp(context, pin.base, point.x, point.y, 1.15, 1);
    }
    const lifted = hoverPin ?? fadingPin;
    const liftedPoint = lifted && hoverMix > 0 ? livePoint(map, lifted.layer) : null;
    if (liftedPoint && visible(liftedPoint, size, 40)) {
      const { x, y } = liftedPoint;
      stamp(context, lifted.hover, x, y, 0.7 + 0.3 * hoverMix, hoverMix);
      context.globalAlpha = 0.9 * hoverMix;
      context.lineWidth = 1.2;
      context.strokeStyle = '#e9fffa';
      context.beginPath();
      context.arc(x, y, lifted.hover.radius + 2.5, 0, Math.PI * 2);
      context.stroke();
    }
    context.globalAlpha = 1;
    return pulseOnScreen;
  }

  function tick(now) {
    frame = 0;
    const elapsed = lastFrame ? Math.min(64, now - lastFrame) : 16;
    lastFrame = now;
    let pulseOnScreen = false;
    // With no pins, the canvases are cleared once and then left alone while the map moves.
    if (!zooming && !(blank && !pins.length)) {
      blank = !pins.length;
      // One extra frame past the reveal settles every pin at full size.
      if (baseDirty || now - revealStart < revealTotal + 40) drawBase(now);
      baseDirty = false;
      pulseOnScreen = drawFx(now, elapsed);
    }
    const settling = now - revealStart < revealTotal + 40 || hoverMix !== (hoverPin ? 1 : 0);
    if (wantsFrame({ zooming, hidden: document.hidden, settling, pulseOnScreen, reduced: motionReduced() })) frame = requestAnimationFrame(tick);
    else lastFrame = 0;
  }

  // During an animated zoom both canvases scale with the map, like Leaflet's own renderers, and are
  // redrawn when it ends.
  function animateZoom(event) {
    zooming = true;
    const scale = map.getZoomScale(event.zoom);
    const origin = map.project(event.center, event.zoom)
      .subtract(map.getSize().divideBy(2))
      .add(L.DomUtil.getPosition(map.getPane('mapPane')))
      .round();
    const offset = map.project(topLeft, event.zoom).subtract(origin);
    for (const canvas of [base, fx]) L.DomUtil.setTransform(canvas, offset, scale);
  }

  function viewChanged() {
    baseDirty = true;
    request();
  }

  map.on('move resize viewreset', viewChanged);
  map.on('zoomanim', animateZoom);
  map.on('zoomend', () => {
    zooming = false;
    viewChanged();
  });
  map.on('popupopen', () => map.closeTooltip(tip));
  // The heatmap toggle dims the pins. A click-placing tool makes the results canvas ignore the pointer, so
  // its mouseout never comes: drop the hover when one turns on.
  let heatOn = container.classList.contains('heat-on');
  let toolOn = clickToolClasses.some(name => container.classList.contains(name));
  new MutationObserver(() => {
    const tool = clickToolClasses.some(name => container.classList.contains(name));
    if (tool !== toolOn) {
      toolOn = tool;
      if (tool && hoverKey != null) setHover(null);
    }
    if (container.classList.contains('heat-on') === heatOn) return;
    heatOn = !heatOn;
    baseDirty = true;
    request();
  }).observe(container, { attributes: true, attributeFilter: ['class'] });
  window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', request);
  // The loop stops while the tab is hidden; redraw and pick the pulse back up when it shows again.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) viewChanged();
  });

  function showTip(latlng, label, color) {
    if (!label?.title) return;
    const box = element('div', 'atlas-pin-tip-body');
    const dot = element('span', 'atlas-pin-tip-dot');
    dot.style.background = color;
    dot.style.boxShadow = `0 0 6px ${color}`;
    box.append(dot, element('strong', 'atlas-pin-tip-name', label.title));
    if (label.detail) box.append(element('span', 'atlas-pin-tip-tag', label.detail));
    tip.setContent(box);
    map.openTooltip(tip, latlng);
  }

  function shapeState(key) {
    if (key === hoverKey) return 'hover';
    return key === selectedKey ? 'selected' : 'base';
  }

  function restyle(key) {
    if (key == null) return;
    for (const shape of shapes.get(key) ?? []) shape.layer.setStyle(shapeStyle(shape.look, shapeState(key), { glow }));
  }

  function setHover(key, pin = null) {
    const previous = hoverKey;
    hoverKey = key;
    if (hoverPin && hoverPin !== pin) fadingPin = hoverPin;
    hoverPin = pin;
    if (pin) fadingPin = null;
    if (previous !== key) {
      restyle(previous);
      restyle(key);
    }
    if (key == null) map.closeTooltip(tip);
    request();
  }

  function track(key, target, look, label) {
    looks.set(key, look);
    const add = layer => {
      if (layer.getLatLng && layer.setRadius) {
        const pin = {
          key,
          layer,
          base: pinStyle(look),
          hover: pinStyle(look, 'hover'),
          timing: { delay: 0, duration: 0 }
        };
        // GeoJSON applies the line style to every layer it makes, so turn the hit circle invisible again.
        layer.setStyle({ stroke: false, fill: false });
        pins.push(pin);
        pinsByKey.set(key, [...(pinsByKey.get(key) ?? []), pin]);
        layer.on('mouseover', () => {
          setHover(key, pin);
          showTip(layer.getLatLng(), label, pin.base.color);
        });
        layer.on('mouseout', () => setHover(null));
        // Redraw when the hit layer joins, leaves or moves on the map; the tooltip follows it or closes with it.
        layer.on('add remove move', event => {
          if (hoverPin === pin) {
            if (event.type === 'remove') setHover(null);
            else tip.setLatLng(layer.getLatLng());
          }
          viewChanged();
        });
      } else if (layer.setStyle && layer.getLatLngs) {
        shapes.set(key, [...(shapes.get(key) ?? []), { layer, look }]);
        layer.on('mouseover', event => {
          setHover(key);
          showTip(event.latlng, label, shapeStyle(look).color);
        });
        layer.on('mouseout', () => setHover(null));
      } else if (layer.eachLayer) {
        layer.eachLayer(add);
      }
    };
    add(target);
  }

  const legend = L.control({ position: 'bottomright' });
  const legendBox = element('div', 'pin-legend');
  L.DomEvent.disableClickPropagation(legendBox);
  L.DomEvent.disableScrollPropagation(legendBox);
  legend.onAdd = () => legendBox;
  let legendShown = readLegendOpen();

  function renderLegend(entries) {
    if (!entries.length) {
      legend.remove();
      return;
    }
    const toggle = element('button', 'pin-legend-toggle', 'Pin colors');
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(legendShown));
    const list = element('div', 'pin-legend-list');
    list.hidden = !legendShown;
    toggle.addEventListener('click', () => {
      legendShown = !legendShown;
      toggle.setAttribute('aria-expanded', String(legendShown));
      list.hidden = !legendShown;
      saveLegendOpen(legendShown);
    });
    for (const entry of entries) {
      if (entry.kind === 'swatch') {
        const row = element('div', 'pin-legend-row');
        const swatch = element('span', `pin-legend-swatch${entry.key === 'removed' ? ' is-dashed' : ''}`);
        swatch.style.setProperty('--pin-color', entry.color);
        row.append(swatch, element('span', 'pin-legend-label', entry.label), element('span', 'pin-legend-count', entry.count.toLocaleString()));
        list.append(row);
      } else {
        const ramp = element('div', 'pin-legend-ramp');
        const bar = element('div', 'pin-legend-bar');
        bar.style.setProperty('--pin-from', entry.from);
        bar.style.setProperty('--pin-to', entry.to);
        const scale = element('div', 'pin-legend-scale');
        scale.append(element('span', null, entry.low), element('span', null, entry.high));
        ramp.append(element('div', 'pin-legend-label', `${entry.label}: brighter fits better`), bar, scale);
        list.append(ramp);
      }
    }
    legendBox.replaceChildren(toggle, list);
    if (!legendBox.parentNode) legend.addTo(map);
  }

  return {
    renderer,
    // Point results get an invisible circle on the results canvas; the pin itself is drawn on the pin canvas.
    hitStyle: { renderer, stroke: false, fill: false, radius: 6 },
    shapeStyle: look => ({ ...shapeStyle(look, 'base', { glow }), renderer }),

    clear() {
      pins = [];
      pinsByKey = new Map();
      shapes = new Map();
      looks = new Map();
      glow = true;
      hoverKey = null;
      hoverPin = null;
      fadingPin = null;
      hoverMix = 0;
      selectedKey = null;
      revealTotal = 0;
      blank = false;
      map.closeTooltip(tip);
      baseDirty = true;
      request();
    },

    track,

    // Starts the staggered reveal of the tracked pins, nearest to the map center first, and updates the legend.
    reveal() {
      const shapeCount = [...shapes.values()].reduce((total, list) => total + list.length, 0);
      if (shapeCount > shapeGlowLimit) {
        glow = false;
        for (const key of shapes.keys()) restyle(key);
      }
      // Pins take hovers and clicks before the lines and areas around them.
      for (const pin of pins) pin.layer.bringToFront();
      const size = map.getSize();
      const center = size.divideBy(2);
      const distances = pins.map(pin => {
        const point = livePoint(map, pin.layer);
        return point && visible(point, size, 0) ? point.distanceTo(center) : Infinity;
      });
      const schedule = staggerSchedule(distances, { reduced: motionReduced() });
      pins.forEach((pin, index) => { pin.timing = schedule[index]; });
      revealTotal = revealLength(schedule);
      revealStart = performance.now();
      baseDirty = true;
      renderLegend(legendEntries({ changes: [...looks.values()].map(look => look.change), ranked: [...looks.values()].some(look => look.ranked) }));
      request();
    },

    // Redraws the tracked pins, lines, areas and legend in the current pinPalette, after a theme change.
    retheme() {
      sprites.clear();
      for (const pin of pins) {
        const look = looks.get(pin.key);
        pin.base = pinStyle(look);
        pin.hover = pinStyle(look, 'hover');
      }
      for (const key of shapes.keys()) restyle(key);
      if (looks.size) renderLegend(legendEntries({ changes: [...looks.values()].map(look => look.change), ranked: [...looks.values()].some(look => look.ranked) }));
      baseDirty = true;
      request();
    },

    select(key) {
      const previous = selectedKey;
      selectedKey = key;
      restyle(previous);
      restyle(key);
      request();
    }
  };
}
