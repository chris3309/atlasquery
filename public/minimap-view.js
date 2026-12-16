import { densityDots, dragCenter, isClick, keyPan, minimapExpanded, minimapNarrowQuery, minimapStorageKey, minimapZoom, onBox, panTarget, viewportBox } from './minimap.js';

// The same OpenStreetMap raster the app falls back to for its Dark basemap, darkened with the same
// CSS filter. One small raster map at low zoom is a handful of tiles, where a second MapLibre map
// would mean another WebGL context and another vector style download.
const tileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const svgNamespace = 'http://www.w3.org/2000/svg';

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content != null) node.textContent = content;
  return node;
}

function icon(id) {
  const svg = document.createElementNS(svgNamespace, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(svgNamespace, 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}

function storedChoice() {
  try {
    return localStorage.getItem(minimapStorageKey);
  } catch {
    return null;
  }
}

function saveChoice(expanded) {
  try {
    localStorage.setItem(minimapStorageKey, expanded ? 'expanded' : 'collapsed');
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the toggle still works for this visit.
  }
}

// A live overview inset: a second, small Leaflet map about five zoom levels out that follows the
// main map, with the main view drawn as a glowing box. Click it to move the main map there, drag
// the box to pan, or focus it and use the arrow keys. `points` returns [lat, lng] pairs of the
// current results, shown as tiny density dots; call refresh() when the results change.
export function createMinimap({ map, element: root, points = () => [] }) {
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const narrow = matchMedia(minimapNarrowQuery);
  let expanded = minimapExpanded(storedChoice(), window.innerWidth);
  let mini = null;
  let attached = false;
  let frameRequest = 0;
  let box = null;
  let drag = null;
  let settling = false;
  let cachedPoints = [];

  const frame = element('div', 'minimap-frame');
  frame.id = 'minimap-frame';
  const mapBox = element('div', 'minimap-map');
  const surface = element('div', 'minimap-surface');
  surface.tabIndex = 0;
  surface.setAttribute('role', 'group');
  surface.setAttribute('aria-roledescription', 'overview map');
  surface.setAttribute('aria-label', 'Overview map. Click to move the main map there, drag the box, or use the arrow keys to pan.');
  const view = element('div', 'minimap-view');
  view.setAttribute('aria-hidden', 'true');
  const dots = element('canvas', 'minimap-dots');
  dots.setAttribute('aria-hidden', 'true');
  const cross = element('div', 'minimap-cross');
  cross.setAttribute('aria-hidden', 'true');
  surface.append(view, dots, cross);
  const label = element('span', 'minimap-label', 'Overview');
  label.setAttribute('aria-hidden', 'true');
  const zoomTag = element('span', 'minimap-zoom');
  label.append(zoomTag);
  const credit = element('a', 'minimap-credit', '© OpenStreetMap');
  credit.href = 'https://www.openstreetmap.org/copyright';
  credit.target = '_blank';
  credit.rel = 'noreferrer';
  frame.append(mapBox, surface, label, credit);
  const toggle = element('button', 'minimap-toggle');
  toggle.type = 'button';
  toggle.setAttribute('aria-controls', frame.id);
  const toggleIcon = icon('i-map');
  toggle.append(toggleIcon);
  root.replaceChildren(frame, toggle);

  function ensureMap() {
    if (mini) return;
    mini = L.map(mapBox, {
      zoomControl: false,
      attributionControl: false,
      dragging: false,
      touchZoom: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      inertia: false,
      zoomAnimation: false,
      markerZoomAnimation: false,
      fadeAnimation: !reduceMotion.matches,
      minZoom: 0,
      maxZoom: 13
    }).setView(map.getCenter(), minimapZoom(map.getZoom()));
    L.tileLayer(tileUrl, {
      maxZoom: 13,
      keepBuffer: 1,
      updateWhenZooming: false,
      className: 'minimap-tiles',
      referrerPolicy: 'strict-origin-when-cross-origin'
    }).addTo(mini);
    // Only while the overview animates back under the main view after a drag.
    mini.on('move', () => {
      if (settling) draw();
    });
  }

  function schedule() {
    if (!attached || frameRequest) return;
    frameRequest = requestAnimationFrame(sync);
  }

  function sync() {
    frameRequest = 0;
    if (!mini || !attached) return;
    // While the box is dragged the overview holds still, so the box can travel under the pointer.
    if (!drag && !settling) mini.setView(map.getCenter(), minimapZoom(map.getZoom()), { animate: false });
    draw();
  }

  function draw() {
    if (!mini) return;
    const size = mini.getSize();
    const bounds = map.getBounds();
    box = viewportBox(mini.latLngToContainerPoint(bounds.getNorthWest()), mini.latLngToContainerPoint(bounds.getSouthEast()), size);
    view.hidden = !box;
    cross.hidden = !box;
    if (box) {
      view.style.transform = `translate(${box.left}px, ${box.top}px)`;
      view.style.width = `${box.width}px`;
      view.style.height = `${box.height}px`;
      view.classList.toggle('is-clipped', box.clipped);
      cross.style.transform = `translate(${box.centerX}px, ${box.centerY}px)`;
    }
    zoomTag.textContent = `z${mini.getZoom()}`;
    drawDots(size);
  }

  function drawDots(size) {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.round(size.x * ratio);
    const height = Math.round(size.y * ratio);
    if (dots.width !== width || dots.height !== height) {
      dots.width = width;
      dots.height = height;
    }
    const context = dots.getContext('2d');
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, size.x, size.y);
    if (!cachedPoints.length) return;
    const projected = cachedPoints.map(([lat, lng]) => mini.latLngToContainerPoint([lat, lng]));
    context.fillStyle = '#b8fbec';
    context.shadowColor = 'rgba(92, 228, 200, 0.9)';
    context.shadowBlur = 4;
    for (const dot of densityDots(projected, size, { cell: 3, maxDots: 350 })) {
      context.globalAlpha = dot.intensity;
      context.beginPath();
      context.arc(dot.x, dot.y, 1 + Math.min(1.3, Math.log2(dot.count) * 0.35), 0, Math.PI * 2);
      context.fill();
    }
    context.globalAlpha = 1;
  }

  function attach() {
    if (attached) return;
    attached = true;
    map.on('move zoom viewreset resize', schedule);
    mini.invalidateSize({ pan: false });
    schedule();
  }

  function detach() {
    if (!attached) return;
    attached = false;
    map.off('move zoom viewreset resize', schedule);
    cancelAnimationFrame(frameRequest);
    frameRequest = 0;
    endDrag(false);
  }

  function render() {
    const available = !narrow.matches;
    root.hidden = !available;
    root.classList.toggle('is-expanded', expanded);
    frame.inert = !expanded;
    toggle.setAttribute('aria-expanded', String(expanded));
    const text = expanded ? 'Hide overview map' : 'Show overview map';
    toggle.setAttribute('aria-label', text);
    toggle.title = text;
    toggleIcon.firstChild.setAttribute('href', expanded ? '#i-minus' : '#i-map');
    if (expanded && available) {
      ensureMap();
      attach();
    } else {
      detach();
    }
  }

  toggle.addEventListener('click', () => {
    expanded = !expanded;
    saveChoice(expanded);
    render();
  });
  narrow.addEventListener('change', render);

  // Pointer position in overview pixels. The frame is only scaled while it animates open, so the
  // ratio keeps a click during the animation on target.
  function local(event) {
    const rect = surface.getBoundingClientRect();
    const scale = surface.offsetWidth ? rect.width / surface.offsetWidth : 1;
    return { x: (event.clientX - rect.left) / (scale || 1), y: (event.clientY - rect.top) / (scale || 1) };
  }

  // Moves the main map to a spot on the overview the way a mouse drag of the main map does: one
  // movestart, a raw pan with a move event per step, one moveend on release. That keeps the app's
  // moveend work (query refresh, coordinates) to one run per drag instead of one per frame.
  function moveMain(point) {
    const target = panTarget(mini.containerPointToLatLng([point.x, point.y]));
    if (!target) return;
    const goal = map.latLngToContainerPoint(target);
    const size = map.getSize();
    const offset = L.point(goal.x - size.x / 2, goal.y - size.y / 2).round();
    if (!offset.x && !offset.y) return;
    if (typeof map._rawPanBy === 'function') {
      map._rawPanBy(offset);
      map.fire('move');
    } else {
      map.panBy(offset, { animate: false });
    }
  }

  function settle() {
    if (!mini || !attached) return;
    if (reduceMotion.matches) {
      schedule();
      return;
    }
    settling = true;
    mini.once('moveend', () => {
      settling = false;
      schedule();
    });
    mini.panTo(map.getCenter(), { animate: true, duration: 0.45, easeLinearity: 0.2 });
  }

  function endDrag(moved) {
    if (!drag) return;
    const { id, moving: wasMoving } = drag;
    // Cleared first, since releasing the capture can fire lostpointercapture, which ends the drag too.
    drag = null;
    if (surface.hasPointerCapture?.(id)) surface.releasePointerCapture(id);
    root.classList.remove('is-dragging');
    if (wasMoving && typeof map._rawPanBy === 'function') map.fire('moveend');
    if (moved) settle();
  }

  surface.addEventListener('pointerdown', event => {
    if (!mini || event.button !== 0 || drag) return;
    const point = local(event);
    const grabbed = onBox(point, box);
    drag = {
      id: event.pointerId,
      start: point,
      origin: grabbed ? { x: box.centerX, y: box.centerY } : point,
      grabbed,
      moving: false
    };
    surface.setPointerCapture?.(event.pointerId);
    if (grabbed) root.classList.add('is-dragging');
    surface.focus({ preventScroll: true });
    event.preventDefault();
  });

  surface.addEventListener('pointermove', event => {
    const point = local(event);
    if (!drag) {
      surface.classList.toggle('is-over-box', onBox(point, box));
      return;
    }
    if (!drag.moving) {
      if (isClick(drag.start, point)) return;
      drag.moving = true;
      // Halt a pan still animating from an earlier click, which would fight the drag.
      map.stop();
      root.classList.add('is-dragging');
      if (typeof map._rawPanBy === 'function') map.fire('movestart');
    }
    moveMain(dragCenter(drag.origin, drag.start, point, mini.getSize()));
  });

  surface.addEventListener('pointerup', event => {
    if (!drag || event.pointerId !== drag.id) return;
    const point = local(event);
    if (!drag.moving && isClick(drag.start, point)) {
      endDrag(false);
      const target = panTarget(mini.containerPointToLatLng([point.x, point.y]));
      if (target) map.panTo(target, { animate: !reduceMotion.matches, duration: 0.5, easeLinearity: 0.2 });
      return;
    }
    endDrag(true);
  });

  surface.addEventListener('pointercancel', () => endDrag(true));
  surface.addEventListener('lostpointercapture', () => endDrag(true));

  surface.addEventListener('keydown', event => {
    const offset = keyPan(event.key, map.getSize());
    if (!offset) return;
    event.preventDefault();
    map.panBy([offset.x, offset.y], { animate: !reduceMotion.matches, duration: 0.35 });
  });

  render();

  return {
    // Results changed: read their positions once, then each frame only projects them.
    refresh() {
      cachedPoints = (points() ?? []).filter(point => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]));
      if (mini && attached) draw();
    },
    get expanded() {
      return expanded;
    }
  };
}
