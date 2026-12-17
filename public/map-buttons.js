// The map's button column (.map-controls) wraps into extra columns, growing leftward, when the map
// is too short for one. Overlays beside it (go to box, panels, bars, legends, overview map, timeline)
// keep clear of it through the --map-tools-width custom property on the map panel, which CSS
// defaults to one column. This module measures how wide the wrapped column really is and keeps
// that property up to date as the map resizes.

// The occupied width in CSS pixels, from the column's right edge to the left edge of its leftmost
// box, or null when nothing is laid out (the map is hidden).
export function buttonColumnWidth(container, boxes) {
  const right = container?.right;
  if (!Number.isFinite(right)) return null;
  let left = Infinity;
  for (const box of boxes ?? []) {
    if (!box || !(box.width > 0) || !(box.height > 0) || !Number.isFinite(box.left)) continue;
    left = Math.min(left, box.left);
  }
  if (!Number.isFinite(left) || left >= right) return null;
  return Math.ceil(right - left);
}

export function watchButtonColumn(panel, column, { Observer = globalThis.ResizeObserver } = {}) {
  if (!panel || !column) return { measure() {}, stop() {} };
  let last = null;
  const measure = () => {
    const width = buttonColumnWidth(column.getBoundingClientRect(), [...column.children].map(child => child.getBoundingClientRect()));
    if (width === null || width === last) return;
    last = width;
    panel.style.setProperty('--map-tools-width', `${width}px`);
  };
  measure();
  // The column rewraps when the map's height changes, which a resize of the panel reports.
  const observer = typeof Observer === 'function' ? new Observer(measure) : null;
  observer?.observe(panel);
  observer?.observe(column);
  return { measure, stop: () => observer?.disconnect() };
}
