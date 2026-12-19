import {
  amberMix, beamAngle, boundsCenter, mixColor, parseHexColor, pingFrame, pingSchedule, pulseLevel,
  radarPreference, radarStorageKey, radarTiming, ringRadii, sweepLevel
} from './radar.js';
import { luminance, mapToolColors } from './map-tool-colors.js';

const paneName = 'atlas-radar';
const amber = [255, 200, 87];

function savedPreference() {
  try {
    return radarPreference(localStorage.getItem(radarStorageKey));
  } catch {
    return false;
  }
}

function savePreference(on) {
  try {
    localStorage.setItem(radarStorageKey, on ? 'on' : 'off');
  } catch {
    // Storage can be unavailable (private mode, blocked cookies); the toggle still works for this visit.
  }
}

const rgba = ([r, g, b], alpha) => `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;

// A radar sweep over the map while a query runs: range rings, a crosshair and a rotating beam in the theme's accent
// around the search area's center, drawn on one canvas in its own pane that never takes pointer
// events. found() fades it out and pings each result in the order the radar would reach it;
// fail() turns it amber and stops it. With reduced motion the beam does not turn: the rings breathe
// in opacity instead, and results appear without pings.
//
// busy(working) follows the app's running state, aim(bounds) moves the center to a search box
// once it is known, and `points` returns [lat, lon] pairs for the current results.
export function createRadarSweep({ map, toggle, points, notify = () => {} }) {
  const motion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  // The theme's map tool accent (map-tool-colors.js), read at every frame so a theme change shows at once.
  let accent = parseHexColor(mapToolColors.accent);
  // The dot at a ping's center: near white on dark themes, a deep shade of the accent on light ones.
  let dot = [242, 255, 252];
  let enabled = savedPreference();
  let canvas = null;
  let frame = 0;
  let sweep = null; // { center, startedAt, endedAt, outcome, angle, pings, reduced }

  function ensureCanvas() {
    if (canvas) return canvas;
    if (!map.getPane(paneName)) {
      const pane = map.createPane(paneName);
      // Above result shapes (400), under markers, tooltips and popups, and never in the way of a click.
      pane.style.zIndex = 450;
      pane.style.pointerEvents = 'none';
    }
    canvas = L.DomUtil.create('canvas', 'atlas-radar leaflet-zoom-hide', map.getPane(paneName));
    canvas.setAttribute('aria-hidden', 'true');
    return canvas;
  }

  function clear() {
    cancelAnimationFrame(frame);
    frame = 0;
    sweep = null;
    if (canvas) canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function currentAngle(now) {
    if (!sweep || sweep.reduced) return beamAngle(0);
    if (sweep.outcome === 'fail' && sweep.endedAt != null) return sweep.angle;
    return beamAngle(now - sweep.startedAt);
  }

  function centerPoint() {
    return map.latLngToContainerPoint(sweep.center);
  }

  function drawScope(context, size, now, level) {
    const center = centerPoint();
    const { radius, rings } = ringRadii(size.x, size.y, center);
    if (!radius) return;
    const color = sweep.outcome === 'fail' ? mixColor(accent, amber, amberMix(now, sweep.endedAt)) : accent;
    const breath = sweep.reduced ? pulseLevel(now - sweep.startedAt) : 1;
    const strength = level * breath;

    // Soft glow at the center, so the eye finds where the search is.
    const glow = context.createRadialGradient(center.x, center.y, 0, center.x, center.y, Math.min(radius, 140));
    glow.addColorStop(0, rgba(color, .14 * strength));
    glow.addColorStop(1, rgba(color, 0));
    context.fillStyle = glow;
    context.fillRect(center.x - 140, center.y - 140, 280, 280);

    context.lineWidth = 1;
    rings.forEach((ring, index) => {
      context.beginPath();
      context.arc(center.x, center.y, ring, 0, Math.PI * 2);
      context.setLineDash(index === rings.length - 1 ? [] : [3, 7]);
      context.strokeStyle = rgba(color, (index === 0 && sweep.reduced ? .5 : .2) * strength);
      context.stroke();
    });
    context.setLineDash([2, 6]);
    context.strokeStyle = rgba(color, .18 * strength);
    context.beginPath();
    context.moveTo(center.x - radius, center.y);
    context.lineTo(center.x + radius, center.y);
    context.moveTo(center.x, center.y - radius);
    context.lineTo(center.x, center.y + radius);
    context.stroke();
    context.setLineDash([]);

    if (!sweep.reduced) drawBeam(context, center, radius, currentAngle(now), color, level);

    context.beginPath();
    context.arc(center.x, center.y, 2.6, 0, Math.PI * 2);
    context.fillStyle = rgba(color, .9 * strength);
    context.shadowColor = rgba(color, .8 * strength);
    context.shadowBlur = 8;
    context.fill();
    context.shadowBlur = 0;
  }

  function drawBeam(context, center, radius, angle, color, level) {
    const trail = radarTiming.trail;
    context.beginPath();
    context.moveTo(center.x, center.y);
    context.arc(center.x, center.y, radius, angle - trail, angle);
    context.closePath();
    if (typeof context.createConicGradient === 'function') {
      const fraction = trail / (Math.PI * 2);
      const beam = context.createConicGradient(angle - trail, center.x, center.y);
      beam.addColorStop(0, rgba(color, 0));
      beam.addColorStop(fraction * .7, rgba(color, .07 * level));
      beam.addColorStop(fraction, rgba(color, .26 * level));
      beam.addColorStop(Math.min(1, fraction + .0001), rgba(color, 0));
      context.fillStyle = beam;
      context.fill();
    } else {
      // Browsers without conic gradients get the tail as thin wedges that fade toward the back.
      const slices = 18;
      for (let slice = 0; slice < slices; slice++) {
        const from = angle - trail + (trail * slice) / slices;
        context.beginPath();
        context.moveTo(center.x, center.y);
        context.arc(center.x, center.y, radius, from, from + trail / slices + .01);
        context.closePath();
        context.fillStyle = rgba(color, .26 * level * ((slice + 1) / slices) ** 2);
        context.fill();
      }
    }
    // The leading edge: a bright line that fades with range.
    const tip = { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
    const edge = context.createLinearGradient(center.x, center.y, tip.x, tip.y);
    edge.addColorStop(0, rgba(color, .85 * level));
    edge.addColorStop(1, rgba(color, .06 * level));
    context.strokeStyle = edge;
    context.lineWidth = 1.5;
    context.shadowColor = rgba(color, .7 * level);
    context.shadowBlur = 10;
    context.beginPath();
    context.moveTo(center.x, center.y);
    context.lineTo(tip.x, tip.y);
    context.stroke();
    context.shadowBlur = 0;
  }

  // Returns true while any ping is still waiting or showing.
  function drawPings(context, now) {
    if (!sweep.pings?.length) return false;
    let pending = false;
    context.shadowColor = rgba(accent, .8);
    context.shadowBlur = 6;
    for (const ping of sweep.pings) {
      const age = now - sweep.pingStart - ping.delay;
      if (age < 0) { pending = true; continue; }
      const ring = pingFrame(age);
      if (!ring) continue;
      pending = true;
      const point = map.latLngToContainerPoint(ping.latlng);
      context.beginPath();
      context.arc(point.x, point.y, ring.radius, 0, Math.PI * 2);
      context.lineWidth = ring.width;
      context.strokeStyle = rgba(accent, .9 * ring.alpha);
      context.stroke();
      if (ring.dot > 0) {
        context.beginPath();
        context.arc(point.x, point.y, 3.2, 0, Math.PI * 2);
        context.fillStyle = rgba(dot, .9 * ring.dot);
        context.fill();
      }
    }
    context.shadowBlur = 0;
    return pending;
  }

  function draw() {
    frame = 0;
    if (!sweep || !canvas) return;
    const now = performance.now();
    accent = parseHexColor(mapToolColors.accent);
    dot = luminance(mapToolColors.halo) > .5 ? mixColor(accent, [0, 0, 0], .45) : mixColor(accent, [255, 255, 255], .85);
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
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);

    const level = sweepLevel(now, sweep);
    if (level > .004) drawScope(context, size, now, level);
    const pinging = drawPings(context, now);
    const scanning = sweep.outcome === 'scan' || level > .004;
    if (scanning || pinging) schedule();
    else clear();
  }

  function begin() {
    if (!enabled) return;
    ensureCanvas();
    sweep = { center: map.getCenter(), startedAt: performance.now(), endedAt: null, outcome: 'scan', angle: 0, pings: [], pingStart: 0, reduced: Boolean(motion?.matches) };
    schedule();
  }

  // Moves the sweep to the middle of the search box once the query knows it.
  function aim(bounds) {
    const middle = boundsCenter(bounds);
    if (!sweep || sweep.outcome !== 'scan' || !middle) return;
    sweep.center = L.latLng(middle[0], middle[1]);
  }

  // Orders the pings from the current view, so only results on screen ping.
  function planPings() {
    const size = map.getSize();
    const list = points();
    const projected = list.map(([lat, lon]) => map.latLngToContainerPoint([lat, lon]));
    const plan = pingSchedule(projected, centerPoint(), { width: size.x, height: size.y, angle: sweep.angle });
    sweep.pings = plan.pings.map(({ index, delay }) => ({ latlng: L.latLng(list[index][0], list[index][1]), delay }));
    sweep.pingStart = performance.now();
  }

  function found() {
    if (!sweep || sweep.outcome !== 'scan') return;
    const now = performance.now();
    sweep.angle = currentAngle(now);
    sweep.outcome = 'found';
    sweep.endedAt = now;
    if (!sweep.reduced) {
      planPings();
      // When the map moves to fit the results right away (whole world search), ping from the new view.
      const current = sweep;
      const replan = () => {
        if (sweep === current && performance.now() - current.endedAt < 1000) {
          planPings();
          schedule();
        }
      };
      map.once('moveend', replan);
      setTimeout(() => map.off('moveend', replan), 1000);
    }
    schedule();
  }

  function fail() {
    if (!sweep || sweep.outcome !== 'scan') return;
    const now = performance.now();
    sweep.angle = currentAngle(now);
    sweep.outcome = 'fail';
    sweep.endedAt = now;
    schedule();
  }

  // A run that ended without results or an error (canceled) just fades out.
  function busy(working) {
    if (working) {
      if (!sweep || sweep.outcome !== 'scan') begin();
    } else if (sweep?.outcome === 'scan') {
      sweep.angle = currentAngle(performance.now());
      sweep.outcome = 'found';
      sweep.endedAt = performance.now();
      schedule();
    }
  }

  function set(next, { announce = false } = {}) {
    enabled = next;
    toggle.setAttribute('aria-pressed', String(enabled));
    toggle.title = enabled ? 'Turn off the radar sweep while searching' : 'Show a radar sweep while searching';
    if (!enabled) clear();
    if (announce) {
      savePreference(enabled);
      notify(enabled ? 'Radar sweep on: it plays over the map while a query runs' : 'Radar sweep off');
    }
  }

  toggle.addEventListener('click', () => set(!enabled, { announce: true }));
  set(enabled);
  return { busy, aim, found, fail, get on() { return enabled; } };
}
