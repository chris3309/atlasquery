// Overview mini-map math. Pure functions with no Leaflet or DOM, so they run in Node tests;
// minimap-view.js does the drawing and wiring. Points are container pixels of the overview map.

export const minimapStorageKey = 'atlas-query-minimap';
// Screens this narrow use the phone layout, where the overview would cover the map tools.
export const minimapNarrowQuery = '(max-width: 700px)';
// Below this width the overview starts collapsed unless the user opened it before.
export const minimapWideWidth = 1100;
export const minimapZoomOffset = 5;
// Web Mercator stops here; a target past it would send the main map off the edge of the world.
export const maxMercatorLatitude = 85.0511287798;

// The overview's zoom: about five levels out from the main map, so it shows roughly 32 times the
// area, kept to whole levels so tiles are never scaled, and clamped so it never asks for tiles past
// `max` (more detail than an overview needs) or below the world view.
export function minimapZoom(mainZoom, { offset = minimapZoomOffset, min = 0, max = 13 } = {}) {
  if (!Number.isFinite(mainZoom)) return min;
  return Math.min(max, Math.max(min, Math.floor(mainZoom - offset)));
}

// Whether the overview is open: the stored choice when there is one, otherwise open on wide screens.
export function minimapExpanded(stored, viewportWidth) {
  if (stored === 'expanded') return true;
  if (stored === 'collapsed') return false;
  return !(viewportWidth < minimapWideWidth);
}

// The main map's view as a box on the overview, from the overview pixels of its north-west and
// south-east corners. A box smaller than `minSize` grows around its center so it stays visible
// and easy to grab at high zoom. A box larger than the overview (main map zoomed far out) is
// clipped to the frame plus `overflow` pixels, so its glowing edges sit just outside the frame.
// centerX and centerY are always the true center, which is the main map's center.
export function viewportBox(northWest, southEast, size, { minSize = 12, overflow = 3 } = {}) {
  const width = size?.x ?? size?.width;
  const height = size?.y ?? size?.height;
  const values = [northWest?.x, northWest?.y, southEast?.x, southEast?.y, width, height];
  if (!values.every(Number.isFinite) || width <= 0 || height <= 0) return null;
  const centerX = (northWest.x + southEast.x) / 2;
  const centerY = (northWest.y + southEast.y) / 2;
  const boxWidth = Math.max(minSize, Math.abs(southEast.x - northWest.x));
  const boxHeight = Math.max(minSize, Math.abs(southEast.y - northWest.y));
  let left = centerX - boxWidth / 2;
  let top = centerY - boxHeight / 2;
  let right = left + boxWidth;
  let bottom = top + boxHeight;
  const clipped = left < -overflow || top < -overflow || right > width + overflow || bottom > height + overflow;
  left = Math.max(-overflow, left);
  top = Math.max(-overflow, top);
  right = Math.min(width + overflow, right);
  bottom = Math.min(height + overflow, bottom);
  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
    centerX,
    centerY,
    clipped
  };
}

// Whether a point falls on the box, with a few pixels of slack so a small box is easy to grab.
export function onBox(point, box, slack = 4) {
  if (!box || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return false;
  return point.x >= box.left - slack && point.x <= box.left + box.width + slack
    && point.y >= box.top - slack && point.y <= box.top + box.height + slack;
}

// A press that moved no more than `threshold` pixels is a click, which pans the main map to that
// spot; anything further is a drag.
export function isClick(start, end, threshold = 4) {
  if (![start?.x, start?.y, end?.x, end?.y].every(Number.isFinite)) return false;
  return Math.hypot(end.x - start.x, end.y - start.y) <= threshold;
}

// Where the main map's center goes while dragging: the box center at the press, moved with the
// pointer, kept inside the overview so a fling past the frame can't throw the map across the world.
export function dragCenter(origin, start, current, size) {
  const x = origin.x + (current.x - start.x);
  const y = origin.y + (current.y - start.y);
  return clampToFrame({ x, y }, size);
}

export function clampToFrame(point, size) {
  const width = size?.x ?? size?.width;
  const height = size?.y ?? size?.height;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return { x: point.x, y: point.y };
  return { x: Math.min(width, Math.max(0, point.x)), y: Math.min(height, Math.max(0, point.y)) };
}

// The main map's new center for a spot on the overview. Latitude stays inside Web Mercator;
// longitude is left unwrapped because the overview shares the main map's longitude range.
export function panTarget(latLng) {
  const lat = Number(latLng?.lat);
  const lng = Number(latLng?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat: Math.min(maxMercatorLatitude, Math.max(-maxMercatorLatitude, lat)), lng };
}

// Arrow keys on the focused overview pan the main map by a third of its size per press.
export function keyPan(key, size, fraction = 1 / 3) {
  const steps = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const step = steps[key];
  const width = size?.x ?? size?.width;
  const height = size?.y ?? size?.height;
  if (!step || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  return { x: Math.round(step[0] * width * fraction), y: Math.round(step[1] * height * fraction) };
}

// Result density as tiny dots: results binned into `cell`-pixel squares of the overview, one dot
// per occupied square at the mean position of its results, brighter where more results stack up.
// The busiest squares come first and at most `maxDots` are kept, so thousands of results cost a
// few hundred dots.
export function densityDots(points, size, { cell = 4, maxDots = 400 } = {}) {
  const width = size?.x ?? size?.width;
  const height = size?.y ?? size?.height;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return [];
  const step = Math.max(1, cell);
  const cols = Math.ceil(width / step);
  const bins = new Map();
  for (const point of points ?? []) {
    const x = point?.x;
    const y = point?.y;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= width || y >= height) continue;
    const key = Math.floor(y / step) * cols + Math.floor(x / step);
    const bin = bins.get(key);
    if (bin) {
      bin.count++;
      bin.sumX += x;
      bin.sumY += y;
    } else {
      bins.set(key, { count: 1, sumX: x, sumY: y });
    }
  }
  const dots = [...bins.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, Math.max(0, maxDots));
  const max = dots[0]?.count ?? 0;
  return dots.map(({ count, sumX, sumY }) => ({
    x: sumX / count,
    y: sumY / count,
    count,
    // Square root so one busy block does not leave every other dot nearly invisible.
    intensity: max ? 0.4 + 0.6 * Math.sqrt(count / max) : 0
  }));
}
