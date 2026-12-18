import {
  cameraMode, cinematicPreference, cinematicStorageKey, flightDuration, flightReadout, formatDistance,
  formatLatitude, formatLongitude, isFarMove, planFlight
} from './camera-flight.js';

function savedPreference() {
  try {
    return cinematicPreference(localStorage.getItem(cinematicStorageKey));
  } catch {
    return false;
  }
}

function savePreference(on) {
  try {
    localStorage.setItem(cinematicStorageKey, on ? 'on' : 'off');
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the toggle still works for this visit.
  }
}

function create(tag, className, parent, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  parent?.append(node);
  return node;
}

const modifierKeys = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn']);

// Moves the map for jumps the app makes on the user's behalf. A far jump becomes a flyTo whose length
// follows the distance, under a vignette, letterbox bars and a HUD that counts the coordinates to the
// target, and a teal ring pulses where it lands. Short hops keep Leaflet's quick pan, and reduced motion
// jumps straight there. Dragging, scrolling or pressing a key on the map stops the flight where it is;
// a click or key elsewhere lands it at once, so whatever comes next reads the destination's view.
export function createCinematicCamera({ map, panel, toggle }) {
  let enabled = savedPreference();
  let flight = null;
  const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const reducedMotion = () => Boolean(motionQuery?.matches);

  const overlay = create('div', 'flight-overlay', panel);
  overlay.setAttribute('aria-hidden', 'true');
  create('div', 'flight-bar flight-bar-top', overlay);
  create('div', 'flight-bar flight-bar-bottom', overlay);
  const hud = create('div', 'flight-hud', panel);
  hud.setAttribute('aria-hidden', 'true');
  const head = create('div', 'flight-hud-head', hud);
  create('span', 'flight-hud-tag', head, 'FLY TO');
  const track = create('span', 'flight-hud-track', head);
  const progress = create('span', 'flight-hud-progress', track);
  const name = create('div', 'flight-hud-name', hud);
  const rows = {};
  for (const [key, label] of [['lat', 'LAT'], ['lng', 'LNG'], ['dst', 'DST']]) {
    const row = create('div', 'flight-hud-row', hud);
    create('span', 'flight-hud-key', row, label);
    rows[key] = create('span', 'flight-hud-value', row);
  }

  function showToggle() {
    if (!toggle) return;
    toggle.setAttribute('aria-pressed', String(enabled));
    toggle.title = reducedMotion()
      ? 'Cinematic camera (paused while your system reduces motion)'
      : `Cinematic camera: ${enabled ? 'on' : 'off'}`;
  }

  function render(readout) {
    rows.lat.textContent = formatLatitude(readout.lat);
    rows.lng.textContent = formatLongitude(readout.lng);
    rows.dst.textContent = formatDistance(readout.remainingKm);
    progress.style.transform = `scaleX(${readout.progress.toFixed(4)})`;
  }

  function ring(center) {
    if (reducedMotion()) return;
    const marker = L.marker(center, {
      icon: L.divIcon({ className: 'flight-ring', iconSize: [0, 0], html: '<span></span><span></span>' }),
      interactive: false,
      keyboard: false
    }).addTo(map);
    setTimeout(() => marker.remove(), 1400);
  }

  function detach() {
    map.off('moveend', onMoveEnd);
    map.off('movestart', onInterrupted);
    map.getContainer().removeEventListener('wheel', stopInPlace, { capture: true });
    document.removeEventListener('pointerdown', onPointer, true);
    document.removeEventListener('keydown', onKey, true);
    cancelAnimationFrame(flight?.frame);
  }

  // Ends the current flight. keepOverlay is for a new flight taking over, so the bars don't flicker.
  function end(arrived, keepOverlay = false) {
    const current = flight;
    if (!current) return;
    detach();
    flight = null;
    if (!keepOverlay) {
      overlay.classList.remove('is-active');
      hud.classList.remove('is-active');
    }
    if (arrived) {
      render(flightReadout(current.plan, 1));
      ring(current.target);
    }
    current.resolve(arrived);
  }

  const atTarget = () => {
    const { target, zoom } = flight;
    return map.getZoom() === zoom && map.project(map.getCenter(), zoom).distanceTo(map.project(target, zoom)) < 1;
  };

  function onMoveEnd() {
    if (flight && atTarget()) end(true);
  }

  // Another move started (a different control or code path set the view), so this flight is over.
  function onInterrupted() {
    if (flight) end(false);
  }

  // Input on the map hands control back right where the camera is.
  function stopInPlace() {
    if (!flight) return;
    detach();
    map.setView(map.getCenter(), map.getZoom(), { animate: false });
    end(false);
  }

  // Input elsewhere lands the flight, so a search or a popup that follows sees the destination.
  function land() {
    if (!flight) return;
    const { target, zoom } = flight;
    detach();
    map.setView(target, zoom, { animate: false });
    end(true);
  }

  const onMap = event => map.getContainer().contains(event.target);

  function onPointer(event) {
    if (onMap(event)) stopInPlace();
    else land();
  }

  function onKey(event) {
    if (modifierKeys.has(event.key)) return;
    if (onMap(event)) stopInPlace();
    else land();
  }

  function tick() {
    if (!flight) return;
    const t = (performance.now() - flight.started) / flight.duration;
    render(flightReadout(flight.plan, Math.min(t, 0.999)));
    flight.frame = requestAnimationFrame(tick);
  }

  // Where Leaflet's fitBounds would put the map, so the flight and the far check know the destination.
  function boundsView(bounds, { maxZoom, padding } = {}) {
    let zoom = map.getBoundsZoom(bounds, false, L.point(padding ?? [0, 0]).multiplyBy(2));
    if (Number.isFinite(maxZoom)) zoom = Math.min(maxZoom, zoom);
    zoom = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), zoom));
    const southWest = map.project(bounds.getSouthWest(), zoom);
    const northEast = map.project(bounds.getNorthEast(), zoom);
    return { center: map.unproject(southWest.add(northEast).divideBy(2), zoom), zoom };
  }

  function standardMove(target, animate) {
    const options = animate ? {} : { animate: false };
    if (target.bounds) map.fitBounds(target.bounds, { maxZoom: target.maxZoom, padding: target.padding, ...options });
    else if (target.zoom == null && animate) map.panTo(target.center);
    else map.setView(target.center, target.zoom ?? map.getZoom(), options);
  }

  // target: { center, zoom? } or { bounds, maxZoom?, padding? }; label names the destination in the HUD.
  // Resolves true when the map reaches the target and false when the flight was cut short.
  function moveTo(target, { label = '' } = {}) {
    const view = target.bounds ? boundsView(target.bounds, target) : { center: L.latLng(target.center), zoom: target.zoom ?? map.getZoom() };
    const center = map.getCenter();
    const from = { lat: center.lat, lng: center.lng, zoom: map.getZoom() };
    const to = { lat: view.center.lat, lng: view.center.lng, zoom: view.zoom };
    const size = map.getSize();
    const mode = cameraMode({ enabled, reducedMotion: reducedMotion(), far: isFarMove(from, to, size) });
    if (mode !== 'cinematic') {
      end(false);
      standardMove(target, mode === 'standard');
      return Promise.resolve(true);
    }
    end(false, true);
    const plan = planFlight(from, to, size);
    const duration = flightDuration(plan.km, to.zoom - from.zoom);
    let resolve;
    const done = new Promise(settle => { resolve = settle; });
    flight = { plan, target: view.center, zoom: view.zoom, duration: duration * 1000, started: performance.now(), frame: 0, resolve };
    name.textContent = label || `${formatLatitude(to.lat).trim()}, ${formatLongitude(to.lng).trim()}`;
    render(flightReadout(plan, 0));
    overlay.classList.add('is-active');
    hud.classList.add('is-active');
    map.on('moveend', onMoveEnd);
    map.flyTo(view.center, view.zoom, { duration });
    if (!flight) return done;
    map.on('movestart', onInterrupted);
    map.getContainer().addEventListener('wheel', stopInPlace, { capture: true, passive: true });
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    flight.frame = requestAnimationFrame(tick);
    return done;
  }

  toggle?.addEventListener('click', () => {
    enabled = !enabled;
    savePreference(enabled);
    if (!enabled) land();
    showToggle();
  });
  motionQuery?.addEventListener?.('change', () => {
    if (reducedMotion()) land();
    showToggle();
  });
  showToggle();

  return {
    moveTo,
    get enabled() { return enabled; }
  };
}
