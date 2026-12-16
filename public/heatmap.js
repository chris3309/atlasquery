// Density math for the results heatmap. Pure functions: points come in already projected to
// screen pixels, and the canvas layer in heat-layer.js does the drawing.

export const heatStorageKey = 'atlas-heatmap';

// Kernel radius in screen pixels. It grows with zoom so a cluster stays one glowing blob while
// zooming in, and is capped so a single result never covers the whole map.
export function heatRadius(zoom) {
  if (!Number.isFinite(zoom)) return 18;
  return Math.round(Math.min(42, Math.max(12, 12 + (zoom - 9) * 3)));
}

// Smooth falloff (biweight): 1 at the point, easing to 0 at the radius.
export function kernelWeight(distance, radius) {
  if (!(radius > 0) || !(distance >= 0) || distance >= radius) return 0;
  const ratio = distance / radius;
  const falloff = 1 - ratio * ratio;
  return falloff * falloff;
}

// Accumulates kernel weights for each point into a coarse grid of `cell`-pixel squares that covers
// the view plus `radius` on every side, so a cluster just off screen still glows at the edge.
// Returns the grid with its origin in view pixels (negative: it starts above and left of the view).
export function densityGrid(points, { width, height, radius, cell = 4 }) {
  const size = Math.max(1, cell);
  const pad = Math.max(0, radius);
  const cols = Math.max(1, Math.ceil((width + pad * 2) / size));
  const rows = Math.max(1, Math.ceil((height + pad * 2) / size));
  const values = new Float32Array(cols * rows);
  const grid = { cols, rows, cell: size, originX: -pad, originY: -pad, values, max: 0, count: 0 };
  if (!(radius > 0)) return grid;

  // Bin points into cells first, so a thousand results stacked on one block cost one splat.
  const bins = new Map();
  for (const point of points) {
    const x = point?.x;
    const y = point?.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < -pad || y < -pad || x > width + pad || y > height + pad) continue;
    const col = Math.floor((x + pad) / size);
    const row = Math.floor((y + pad) / size);
    if (col >= cols || row >= rows) continue;
    const key = row * cols + col;
    const weight = Number.isFinite(point.weight) && point.weight > 0 ? point.weight : 1;
    bins.set(key, (bins.get(key) ?? 0) + weight);
    grid.count++;
  }

  const reach = Math.ceil(radius / size);
  const kernel = [];
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const weight = kernelWeight(Math.hypot(dx, dy) * size, radius);
      if (weight > 0) kernel.push([dx, dy, weight]);
    }
  }

  for (const [key, weight] of bins) {
    const col = key % cols;
    const row = (key - col) / cols;
    for (const [dx, dy, kernelValue] of kernel) {
      const x = col + dx;
      const y = row + dy;
      if (x < 0 || y < 0 || x >= cols || y >= rows) continue;
      values[y * cols + x] += weight * kernelValue;
    }
  }
  grid.max = largest(values);
  return grid;
}

// Maps densities to 0..1 on a log scale, so a lone result still shows faintly beside a cluster of
// hundreds instead of vanishing.
export function normalizeDensity(values, max = largest(values)) {
  const out = new Float32Array(values.length);
  if (!(max > 0)) return out;
  const scale = Math.log1p(max);
  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    out[index] = value > 0 ? Math.min(1, Math.log1p(value) / scale) : 0;
  }
  return out;
}

function largest(values) {
  let max = 0;
  for (const value of values) if (value > max) max = value;
  return max;
}

// Hot ramp: transparent, then ember purple, red, orange, yellow, and white-hot at the peak.
export const heatStops = [
  [0, [40, 0, 70, 0]],
  [0.12, [96, 8, 120, 90]],
  [0.32, [214, 32, 72, 165]],
  [0.55, [255, 112, 24, 210]],
  [0.78, [255, 206, 46, 235]],
  [1, [255, 252, 224, 255]]
];

export function heatColor(t) {
  const value = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0;
  for (let index = 1; index < heatStops.length; index++) {
    const [end, to] = heatStops[index];
    if (value > end) continue;
    const [start, from] = heatStops[index - 1];
    const mix = end === start ? 1 : (value - start) / (end - start);
    return from.map((channel, channelIndex) => Math.round(channel + (to[channelIndex] - channel) * mix));
  }
  return [...heatStops.at(-1)[1]];
}

// A lookup table of `steps` RGBA colors, so drawing does one array read per cell.
export function heatRamp(steps = 256) {
  const count = Math.max(2, Math.floor(steps));
  const ramp = new Uint8ClampedArray(count * 4);
  for (let index = 0; index < count; index++) ramp.set(heatColor(index / (count - 1)), index * 4);
  return ramp;
}

// RGBA pixels for the grid, one pixel per cell, ready for ImageData and scaling up on the canvas.
export function heatPixels(grid, ramp = heatRamp()) {
  const steps = ramp.length / 4;
  const intensity = normalizeDensity(grid.values, grid.max);
  const pixels = new Uint8ClampedArray(intensity.length * 4);
  for (let index = 0; index < intensity.length; index++) {
    if (intensity[index] <= 0) continue;
    const offset = Math.round(intensity[index] * (steps - 1)) * 4;
    pixels.set(ramp.subarray(offset, offset + 4), index * 4);
  }
  return pixels;
}

// The saved toggle: on only when the browser stored exactly "on".
export function heatPreference(stored) {
  return stored === 'on';
}
