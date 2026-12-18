// Pure state for the photo analysis console: which stage the analysis has reached, the cards a result
// shows, and the widths of its meters. The DOM side lives in photo-console-view.js.

export const photoStages = Object.freeze([
  { id: 'metadata', label: 'Reading metadata' },
  { id: 'sending', label: 'Sending photo' },
  { id: 'waiting', label: 'Waiting for model' },
  { id: 'plotting', label: 'Plotting candidates' }
]);

// Which stages each phase covers. The browser's fetch reports nothing between sending the request and the
// model's answer, so "Sending photo" and "Waiting for model" are one observable span and stay active together
// until the response arrives. Metadata is read when the photo is added, so it is done once analysis starts.
const phaseStages = {
  idle: { done: [], active: [] },
  request: { done: ['metadata'], active: ['sending', 'waiting'] },
  plotting: { done: ['metadata', 'sending', 'waiting'], active: ['plotting'] },
  done: { done: ['metadata', 'sending', 'waiting', 'plotting'], active: [] }
};

// The events the analysis code can actually observe, and the phase each moves to.
const transitions = {
  request: { from: ['idle', 'done', 'error'], to: 'request' },
  response: { from: ['request'], to: 'plotting' },
  plotted: { from: ['plotting'], to: 'done' },
  error: { from: ['request', 'plotting'], to: 'error' },
  reset: { from: ['idle', 'request', 'plotting', 'done', 'error'], to: 'idle' }
};

export const idleConsole = Object.freeze({ phase: 'idle', failedIn: null });

// Moves the console on an observed event. Events out of order (a late response after a reset) are ignored.
export function advanceConsole(state, event) {
  const transition = transitions[event];
  if (!transition || !transition.from.includes(state.phase)) return state;
  if (transition.to === 'error') return { phase: 'error', failedIn: state.phase };
  return { phase: transition.to, failedIn: null };
}

// One row per stage with its state: done, active, failed or pending.
export function stageRows(state) {
  const phase = state.phase === 'error' ? state.failedIn : state.phase;
  const { done, active } = phaseStages[phase] ?? phaseStages.idle;
  return photoStages.map(stage => ({
    ...stage,
    state: done.includes(stage.id) ? 'done'
      : active.includes(stage.id) ? (state.phase === 'error' ? 'failed' : 'active')
        : 'pending'
  }));
}

// The status line under the stages. The waiting text says plainly that no progress is reported.
export function consoleStatus(state) {
  switch (state.phase) {
    case 'request': return 'Sending the photo and waiting for the model. It reports nothing until it answers, which can take up to a minute.';
    case 'plotting': return 'Plotting candidates on the map.';
    case 'done': return 'Analysis complete.';
    case 'error': return 'Analysis stopped.';
    default: return '';
  }
}

// "8 s", "1:05": real time since the request started.
export function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// What the photo's own metadata gave, shown beside the metadata stage.
export function metadataNote(metadata) {
  const { location, taken } = metadata ?? {};
  if (location && taken) return 'GPS + time';
  if (location) return 'GPS';
  if (taken) return 'Time';
  return 'None found';
}

// A meter's fill as a percentage, clamped to 0–100 and rounded to one decimal.
export function meterWidth(value, total) {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.round(Math.min(1, Math.max(0, value / total)) * 1000) / 10;
}

const confidenceLevels = ['low', 'medium', 'high'];

// The model reports confidence as one of three levels, not a number, so the meter has three segments and
// fills one, two or all three. Anything else gives no meter.
export function confidenceMeter(level) {
  const filled = confidenceLevels.indexOf(level) + 1;
  if (!filled) return null;
  return {
    level,
    label: `${level[0].toUpperCase()}${level.slice(1)} confidence`,
    filled,
    segments: confidenceLevels.length,
    width: meterWidth(filled, confidenceLevels.length)
  };
}

const coordinates = location => `${location.latitude.toFixed(3)}, ${location.longitude.toFixed(3)}`;
const radius = location => `within ${location.radius_km.toLocaleString()} km`;

// The cards an analysis shows: the estimated region with its confidence meter, the evidence in the model's
// order, and the other possible locations ranked most likely first. The response gives no likelihood for
// those, so they carry their rank only.
export function analysisCards(analysis) {
  if (!analysis) return { region: null, evidence: [], alternatives: [] };
  const region = analysis.region ?? null;
  return {
    region: region && {
      title: region.place ?? 'Approximate area on the map',
      coordinates: coordinates(region),
      radius: radius(region),
      meter: confidenceMeter(region.confidence),
      location: region
    },
    evidence: (analysis.evidence ?? []).map((text, index) => ({ tag: `E${index + 1}`, text })),
    alternatives: (analysis.alternatives ?? []).map((location, index) => ({
      rank: index + 1,
      tag: `#${index + 1}`,
      title: location.place,
      coordinates: coordinates(location),
      radius: radius(location),
      meter: null,
      location
    }))
  };
}

// Stagger delay for the card at an index, capped so a long list doesn't keep the last card waiting.
export function staggerDelay(index, step = 70, max = 8) {
  return Math.min(Math.max(0, index), max) * step;
}

export const effectsKey = 'atlas-query-photo-effects';

// The scan line and card animations are opt-in: off unless this browser stored "on".
export function effectsPreference(stored) {
  return stored === 'on';
}
