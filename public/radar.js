// Geometry and timing for the radar sweep that plays over the map while a query runs. Pure
// functions: points come in already projected to screen pixels, and radar-sweep.js draws.
// Angles are canvas angles: radians, 0 points east and they grow clockwise, since y points down.

export const radarStorageKey = 'atlas-query-radar-sweep';

export const radarTiming = {
  period: 2600, // one full turn of the beam
  trail: Math.PI * 0.42, // the beam's fading tail, about 75°
  fadeIn: 420,
  fadeOut: 520,
  fail: 600, // amber fade after an error
  failHold: 160, // amber shows at full strength this long before it fades
  pingDelay: 120, // the first ping waits for the sweep to start fading
  ping: 650, // one ping's ring
  spread: 1200, // the last ping starts this long after the first
  pulse: 2400, // reduced-motion opacity pulse
  maxPings: 200
};

const tau = Math.PI * 2;

// The sweep is a decoration, so it is off unless this browser turned it on (Map tools > Radar sweep).
export function radarPreference(value) {
  return value === 'on';
}

export function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

export function normalizeAngle(angle) {
  const turned = angle % tau;
  return turned < 0 ? turned + tau : turned;
}

// The middle of a [south, west, north, east] box as [lat, lon], across the antimeridian too.
export function boundsCenter(bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)) return null;
  const [south, west, north, east] = bounds;
  const wrappedEast = east < west ? east + 360 : east;
  let lon = (west + wrappedEast) / 2;
  if (lon > 180) lon -= 360;
  return [(south + north) / 2, lon];
}

// CSS's cubic-bezier(.2,.8,.2,1), the easing the rest of the app's motion uses.
export function ease(t) {
  if (!(t > 0)) return 0;
  if (t >= 1) return 1;
  const x1 = .2, y1 = .8, x2 = .2, y2 = 1;
  const curve = (s, a, b) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  const slope = (s, a, b) => 3 * a * (1 - s) ** 2 + 6 * (b - a) * s * (1 - s) + 3 * (1 - b) * s * s;
  let s = t;
  for (let step = 0; step < 8; step++) {
    const error = curve(s, x1, x2) - t;
    if (Math.abs(error) < 1e-6) break;
    const d = slope(s, x1, x2);
    if (Math.abs(d) < 1e-6) break;
    s = clamp(s - error / d, 0, 1);
  }
  return curve(s, y1, y2);
}

// Where the beam points `elapsed` ms after the sweep started: north first, then clockwise.
export function beamAngle(elapsed, period = radarTiming.period) {
  const turns = Number.isFinite(elapsed) && period > 0 ? Math.max(0, elapsed) / period : 0;
  return normalizeAngle(-Math.PI / 2 + turns * tau);
}

// The sweep's radius reaches the view's farthest corner from the center, capped at the view's
// diagonal when the center is off screen. Rings divide it about every `spacing` pixels.
export function ringRadii(width, height, center, { spacing = 110, min = 3, max = 7 } = {}) {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(center?.x) || !Number.isFinite(center?.y)) return { radius: 0, rings: [] };
  const corners = [[0, 0], [width, 0], [0, height], [width, height]];
  const far = Math.max(...corners.map(([x, y]) => Math.hypot(x - center.x, y - center.y)));
  const radius = Math.min(far, Math.hypot(width, height));
  const count = clamp(Math.round(radius / Math.max(1, spacing)), min, max);
  return { radius, rings: Array.from({ length: count }, (_, index) => radius * (index + 1) / count) };
}

// Orders results the way the radar "finds" them: nearest first, like a wave leaving the center,
// with a smaller nudge for how far the beam still has to turn to reach each one, so results at the
// same range light up in the beam's direction of travel. Only points within the view (plus a
// margin) ping, and only the `max` nearest of those; the rest appear without one.
// Returns pings as { index, delay } in start order, the count of points left without a ping, and
// the time until the last ping ends.
export function pingSchedule(points, center, {
  width = Infinity, height = Infinity, margin = 24, angle = beamAngle(0),
  spread = radarTiming.spread, max = radarTiming.maxPings, start = radarTiming.pingDelay, ping = radarTiming.ping
} = {}) {
  const list = Array.isArray(points) ? points : [];
  if (!Number.isFinite(center?.x) || !Number.isFinite(center?.y)) return { pings: [], skipped: list.length, duration: 0 };
  const candidates = [];
  list.forEach((point, index) => {
    const x = point?.x;
    const y = point?.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < -margin || y < -margin || x > width + margin || y > height + margin) return;
    const dx = x - center.x;
    const dy = y - center.y;
    candidates.push({ index, distance: Math.hypot(dx, dy), turn: dx || dy ? normalizeAngle(Math.atan2(dy, dx) - angle) : 0 });
  });
  candidates.sort((a, b) => a.distance - b.distance || a.index - b.index);
  const chosen = candidates.slice(0, Math.max(0, Math.floor(max)));
  const farthest = Math.max(1, ...chosen.map(item => item.distance));
  const pings = chosen.map(({ index, distance, turn }) => ({
    index,
    delay: Math.round(start + (distance / farthest) * spread * .75 + (turn / tau) * spread * .25)
  })).sort((a, b) => a.delay - b.delay || a.index - b.index);
  return {
    pings,
    skipped: list.length - pings.length,
    duration: pings.length ? pings[pings.length - 1].delay + ping : 0
  };
}

// One ping's expanding ring `age` ms after it starts, or null before it starts and after it ends.
export function pingFrame(age, { duration = radarTiming.ping, size = 26 } = {}) {
  if (!Number.isFinite(age) || age < 0 || age > duration) return null;
  const progress = ease(age / duration);
  return {
    radius: 3 + (size - 3) * progress,
    alpha: (1 - age / duration) ** 1.4,
    width: 2.2 - 1.4 * progress,
    dot: Math.max(0, 1 - age / (duration * .55))
  };
}

// The sweep's strength from 0 to 1 at `now` (ms), given when it started and, once results or an
// error came back, when it ended and how.
export function sweepLevel(now, { startedAt, endedAt = null, outcome = 'scan', timing = radarTiming } = {}) {
  const shown = ease(clamp((now - startedAt) / timing.fadeIn, 0, 1));
  if (endedAt == null || outcome === 'scan') return shown;
  if (outcome === 'fail') {
    const age = now - endedAt - timing.failHold;
    return shown * (1 - ease(clamp(age / (timing.fail - timing.failHold), 0, 1)));
  }
  return shown * (1 - ease(clamp((now - endedAt) / timing.fadeOut, 0, 1)));
}

// How far the color has turned from the accent to amber after an error, from 0 to 1.
export function amberMix(now, endedAt, timing = radarTiming) {
  if (endedAt == null) return 0;
  return ease(clamp((now - endedAt) / timing.failHold, 0, 1));
}

// The reduced-motion stand-in for rotation: a slow opacity breath between `low` and 1.
export function pulseLevel(elapsed, period = radarTiming.pulse, low = .45) {
  if (!Number.isFinite(elapsed) || !(period > 0)) return 1;
  return low + (1 - low) * (.5 - .5 * Math.cos((elapsed / period) * tau));
}

// "#5ce4c8" or "#5ce" to [r, g, b], or the fallback for anything else.
export function parseHexColor(value, fallback = [92, 228, 200]) {
  const text = String(value ?? '').trim();
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
  if (!match) return fallback;
  const hex = match[1].length === 3 ? [...match[1]].map(digit => digit + digit).join('') : match[1];
  return [0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
}

export function mixColor(from, to, amount) {
  const t = clamp(Number.isFinite(amount) ? amount : 0, 0, 1);
  return from.map((channel, index) => Math.round(channel + (to[index] - channel) * t));
}
