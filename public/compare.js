// Imagery Compare: two imagery layers on one map, split by a draggable vertical divider, for spotting change.
// The choices, labels, tile URLs and clip geometry live here as pure functions; compare-tool.js wires them to
// Leaflet and the page. Wayback releases come from wayback.js and daily days from gibs.js.
import { releaseForDay, waybackAttribution } from './wayback.js';
import { clampDay, gibsAttribution, gibsLayer, gibsLayers, gibsTileUrl } from './gibs.js';
import { formatDay } from './time-machine.js';

// A side's imagery is a string so it can be a <select> value: "wayback:<release>", "satellite" (the EOx
// basemap) or "daily:<GIBS layer id>".
export const satelliteSource = 'satellite';
export const waybackSource = release => `wayback:${release}`;
export const dailySource = layerId => `daily:${layerId}`;

export function parseSource(value) {
  const text = String(value ?? '');
  if (text === satelliteSource) return { kind: 'satellite' };
  const wayback = /^wayback:(\d+)$/.exec(text);
  if (wayback) return { kind: 'wayback', release: Number(wayback[1]) };
  const daily = /^daily:(\w+)$/.exec(text);
  if (daily && gibsLayers.some(layer => layer.id === daily[1])) return { kind: 'daily', layerId: daily[1] };
  return null;
}

// The pickers' choices: every Wayback release newest first, then the Satellite basemap and each daily layer.
export function sourceGroups(releases = []) {
  const groups = [];
  if (releases.length) {
    groups.push({ label: 'Wayback releases', options: releases.map(item => ({ value: waybackSource(item.release), label: `Wayback · ${formatDay(item.day)}` })) });
  }
  groups.push({
    label: 'Other imagery',
    options: [
      { value: satelliteSource, label: 'Satellite · EOxCloudless 2016' },
      ...gibsLayers.map(layer => ({ value: dailySource(layer.id), label: `Daily satellite · ${layer.label}` }))
    ]
  });
  return groups;
}

// The newest Wayback release on the right, and on the left the oldest release, or with the time machine on the
// newest release on or before its date. Releases are sorted newest first. Without a release list, the Satellite
// basemap on the left and yesterday's VIIRS daily imagery on the right.
export function defaultSides(releases = [], timeMachineDay = null) {
  if (!releases?.length) return { left: satelliteSource, right: dailySource(gibsLayers[gibsLayers.length - 1].id) };
  const left = timeMachineDay ? releaseForDay(releases, timeMachineDay) : releases[releases.length - 1];
  return { left: waybackSource(left.release), right: waybackSource(releases[0].release) };
}

// The day a daily side shows: the picked day, or the time machine date when none is picked, or yesterday
// (UTC) when neither is set, kept between the layer's first day and yesterday. start is the layer's first day,
// and clamped says which limit moved the day, if any. Null for other imagery.
export function sideDay(value, { pickedDay = null, timeMachineDay = null, now = new Date() } = {}) {
  const source = parseSource(value);
  if (source?.kind !== 'daily') return null;
  const layer = gibsLayer(source.layerId);
  return { ...clampDay(layer, pickedDay || timeMachineDay, now), start: layer.start };
}

// The text at the top of a side's half of the map. A Wayback date is when Esri published the release.
export function sideLabel(value, { releases = [], day = null } = {}) {
  const source = parseSource(value);
  if (!source) return 'No imagery';
  if (source.kind === 'satellite') return 'Satellite · EOxCloudless 2016';
  if (source.kind === 'daily') return `Daily · ${gibsLayer(source.layerId).label} · ${formatDay(day)} UTC`;
  const release = releases.find(item => item.release === source.release);
  return release ? `Wayback · released ${formatDay(release.day)}` : 'Wayback release unavailable';
}

// The tile layer for a side: its URL template, zoom limit and attribution, with a key that changes whenever
// the tiles do. satellite holds the EOx basemap's url, maxNativeZoom and attribution. Null when nothing fits.
export function sideTiles(value, { releases = [], day = null, satellite = null } = {}) {
  const source = parseSource(value);
  if (!source) return null;
  if (source.kind === 'satellite') {
    if (!satellite?.url) return null;
    return { key: satellite.url, url: satellite.url, maxNativeZoom: satellite.maxNativeZoom, attribution: satellite.attribution };
  }
  if (source.kind === 'daily') {
    const layer = gibsLayer(source.layerId);
    const url = gibsTileUrl(layer, day);
    return { key: url, url, maxNativeZoom: layer.maxNativeZoom, attribution: `${gibsAttribution} (${layer.label}, ${day})` };
  }
  const release = releases.find(item => item.release === source.release);
  if (!release) return null;
  return { key: release.tileUrl, url: release.tileUrl, maxNativeZoom: undefined, attribution: `${waybackAttribution} (${release.day} release)` };
}

// The divider's place as a share of the map width, from 0 (left edge) to 1 (right edge).
export function clampFraction(fraction) {
  return Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0.5;
}

// The share of the map width under a pointer at clientX, for a map whose box starts at left and is width wide.
export function fractionAt(clientX, left, width) {
  if (!(width > 0)) return 0.5;
  return clampFraction((clientX - left) / width);
}

// Arrow keys move the divider 2% of the map width (10% with Shift), Page Up and Page Down 10%, and Home and
// End to the edges. Null for any other key.
export function stepFraction(fraction, key, { large = false } = {}) {
  const step = large ? 0.1 : 0.02;
  const current = clampFraction(fraction);
  const next = {
    ArrowLeft: current - step,
    ArrowDown: current - step,
    ArrowRight: current + step,
    ArrowUp: current + step,
    PageDown: current - 0.1,
    PageUp: current + 0.1,
    Home: 0,
    End: 1
  }[key];
  return next === undefined ? null : clampFraction(Math.round(next * 1000) / 1000);
}

// The divider's x in container pixels.
export function dividerX(fraction, width) {
  return Math.round(clampFraction(fraction) * Math.max(0, width));
}

// The part of the map one side of the divider shows, in the coordinates of the Leaflet pane that holds the
// side's tiles. Leaflet moves its map pane while panning, so origin is where the map container's top-left
// corner sits in that pane (map.containerPointToLayerPoint([0, 0])). The rectangle reaches one map size past
// the three edges away from the divider, so a frame drawn before the next update shows no gap there.
export function clipRect({ fraction, width, height, origin = { x: 0, y: 0 }, side = 'right' }) {
  const x = dividerX(fraction, width);
  const ox = Math.round(origin.x);
  const oy = Math.round(origin.y);
  return {
    left: ox + (side === 'right' ? x : -width),
    right: ox + (side === 'right' ? 2 * width : x),
    top: oy - height,
    bottom: oy + 2 * height
  };
}

// A CSS clip-path for a clipRect. A polygon is used rather than inset(), because Leaflet panes have no size
// and polygon points in pixels are measured from the pane's corner whatever its size.
export function clipPolygon({ left, right, top, bottom }) {
  return `polygon(${left}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${left}px ${bottom}px)`;
}
