// Pure helpers for the cinematic camera: when a map move counts as far, how long its flight lasts, and
// what the flight HUD reads at each moment. The flight path copies Leaflet 1.9's flyTo (van Wijk and
// Nuij's zoom-out-and-in arc, rho 1.42, eased by 1 - (1 - t)^1.5), so the readout follows the map.

export const cinematicStorageKey = 'atlas-query-cinematic-camera';
export const flightRho = 1.42;
const tileSize = 256;
const earthRadiusKm = 6371.0088;
const maxLatitude = 85.0511287798;

// The cinematic camera is opt-in (Map tools > Cinematic camera): off unless this browser turned it on.
export function cinematicPreference(stored) {
  return stored === 'on';
}

// Reduced motion always wins: the map jumps with no overlay. Far moves fly when the toggle is on, and
// everything else keeps the map's ordinary quick pan or zoom.
export function cameraMode({ enabled, reducedMotion, far }) {
  if (reducedMotion) return 'instant';
  return enabled && far ? 'cinematic' : 'standard';
}

// Web Mercator pixels at a zoom level, as Leaflet's EPSG:3857 projects them.
export function project({ lat, lng }, zoom) {
  const scale = tileSize * 2 ** zoom;
  const clamped = Math.max(-maxLatitude, Math.min(maxLatitude, lat));
  const sin = Math.sin(clamped * Math.PI / 180);
  return {
    x: (lng + 180) / 360 * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale
  };
}

export function unproject({ x, y }, zoom) {
  const scale = tileSize * 2 ** zoom;
  const n = Math.PI - 2 * Math.PI * y / scale;
  return { lat: 180 / Math.PI * Math.atan(Math.sinh(n)), lng: x / scale * 360 - 180 };
}

// Great-circle distance on a sphere of the Earth's mean radius.
export function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadiusKm * Math.asin(Math.min(1, Math.sqrt(h)));
}

// A move is far when its target is off screen at the current zoom, or when the zoom changes by more than
// Leaflet animates on its own (4 levels), where the map would otherwise snap without any motion.
export function isFarMove(from, to, size) {
  if (!(size?.x > 0 && size?.y > 0)) return false;
  const a = project(from, from.zoom);
  const b = project(to, from.zoom);
  const offScreen = Math.abs(b.x - a.x) > size.x / 2 || Math.abs(b.y - a.y) > size.y / 2;
  return offScreen || Math.abs(to.zoom - from.zoom) > 4;
}

// Seconds of flight: about 1 s across a town, 2.4 s for 100 km and up to 3.6 s across a continent,
// plus a little for each zoom level crossed.
export function flightDuration(km, zoomDelta = 0) {
  const distance = Number.isFinite(km) && km > 0 ? km : 0;
  const seconds = 0.7 + 0.26 * Math.log2(1 + distance) + 0.05 * Math.abs(zoomDelta || 0);
  return Math.round(Math.min(3.6, Math.max(0.9, seconds)) * 1000) / 1000;
}

// Leaflet's flyTo easing.
export function flightEase(t) {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - (1 - clamped) ** 1.5;
}

const sinh = x => (Math.exp(x) - Math.exp(-x)) / 2;
const cosh = x => (Math.exp(x) + Math.exp(-x)) / 2;

// The arc's constants for a flight from one view to another in a viewport of the given size.
export function planFlight(from, to, size) {
  const startZoom = from.zoom;
  const start = project(from, startZoom);
  const end = project(to, startZoom);
  const w0 = Math.max(size.x, size.y);
  const w1 = w0 * 2 ** (startZoom - to.zoom);
  const u1 = Math.hypot(end.x - start.x, end.y - start.y) || 1;
  const rho2 = flightRho * flightRho;
  const r = i => {
    const b = (w1 * w1 - w0 * w0 + (i ? -1 : 1) * rho2 * rho2 * u1 * u1) / (2 * (i ? w1 : w0) * rho2 * u1);
    const sq = Math.sqrt(b * b + 1) - b;
    return sq < 1e-9 ? -18 : Math.log(sq);
  };
  const r0 = r(0);
  return { from, to, startZoom, start, end, w0, u1, r0, S: (r(1) - r0) / flightRho, km: distanceKm(from, to) };
}

// What the camera shows at time fraction t of the flight: its center, zoom, how far is left and how
// much of the flight has played (eased, for a progress bar). The last frame lands exactly on the target.
export function flightReadout(plan, t) {
  if (t >= 1) return { lat: plan.to.lat, lng: plan.to.lng, zoom: plan.to.zoom, remainingKm: 0, progress: 1 };
  const s = flightEase(t) * plan.S;
  const { w0, r0, u1, start, end, startZoom } = plan;
  const covered = w0 * (cosh(r0) * Math.tanh(r0 + flightRho * s) - sinh(r0)) / (flightRho * flightRho);
  const share = Math.min(1, Math.max(0, covered / u1));
  const point = unproject({ x: start.x + (end.x - start.x) * share, y: start.y + (end.y - start.y) * share }, startZoom);
  const zoom = startZoom + Math.log2(cosh(r0 + flightRho * s) / cosh(r0));
  return { ...point, zoom, remainingKm: distanceKm(point, plan.to), progress: flightEase(t) };
}

// Longitude in -180..180, for a target past the antimeridian.
export function wrapLongitude(lng) {
  const wrapped = ((lng + 180) % 360 + 360) % 360 - 180;
  return wrapped === -180 && lng > 0 ? 180 : wrapped;
}

// Fixed-width readouts, so tabular figures don't jitter while they count.
export function formatLatitude(lat) {
  return `${Math.abs(lat).toFixed(4).padStart(7, ' ')}° ${lat < 0 ? 'S' : 'N'}`;
}

export function formatLongitude(lng) {
  const wrapped = wrapLongitude(lng);
  return `${Math.abs(wrapped).toFixed(4).padStart(8, ' ')}° ${wrapped < 0 ? 'W' : 'E'}`;
}

export function formatDistance(km) {
  if (!(km > 0)) return '0 m';
  if (km < 1) return `${Math.round(km * 1000)} m`;
  if (km < 100) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString('en-US')} km`;
}
