// Encodes the investigation view in the URL hash, so a copied link reopens the same search: the query (or the
// clue plan, for clue searches), the map view and, in newer links, the basemap and its imagery choice, the time
// machine, fire hotspots, the heatmap and the coordinate display's marked point.
// The hash never reaches the server, and a shared query is loaded for review, not run.
// Parsing never throws: a value that is missing, malformed or out of range is ignored and the rest still opens.
import { validatePlan } from './query-plan.js';
import { historyTimestamp } from './time-machine.js';
import { fireDayChoices, fireSensors } from './fire-layer.js';
import { gibsLayers, readDay } from './gibs.js';

const maxQueryLength = 30000;
// A map field is a plain decimal number. Number('') and Number(' ') are 0, so a blank field would
// otherwise move the view to 0° latitude or longitude.
const decimal = /^-?\d+(\.\d+)?$/;
const maxPlanLength = 12000;

export const shareBasemaps = ['dark', 'light', 'wayback', 'daily'];

// The plain Satellite basemap (EOxCloudless 2016) was retired for Wayback, which is sharper, dated and
// follows the time machine. Links and anything else that still names it open Wayback instead.
export function legacyBasemap(name) {
  return name === 'satellite' ? 'wayback' : name;
}
// Short names for the Daily satellite layers, so links stay compact.
const dailyCodes = { modis: gibsLayers[0].id, viirs: gibsLayers[1].id };
const shareHistoryModes = ['asof', 'since'];

function readPoint(text) {
  const parts = String(text).split('/');
  if (parts.length !== 2 || parts.some(part => !part.trim())) return null;
  const [lat, lng] = parts.map(Number);
  return Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

// A clue plan travels as compact JSON arrays in base64url, about a third the length of percent-encoded JSON:
// plan [scope, output, targets, constraints, place, limit, nearby], selection [type, filters],
// filter [key, op, value, end], constraint [anchors, distance, unit, mode], nearby [anchors, distance, unit].
// Trailing nulls and empty lists are left out, and operators use the short codes below.
const opCodes = { equals: '=', not_equals: '!=', exists: '*', missing: '!', prefix: '^', number_range: '..' };
const opNames = Object.fromEntries(Object.entries(opCodes).map(([name, code]) => [code, name]));

function trimmed(values) {
  let end = values.length;
  while (end && (values[end - 1] == null || (Array.isArray(values[end - 1]) && !values[end - 1].length))) end--;
  return values.slice(0, end);
}

const packSelections = selections => selections.map(({ type, filters }) =>
  [type, filters.map(({ key, op, value, end }) => trimmed([key, opCodes[op] ?? op, value ?? null, end ?? null]))]);

function packPlan(plan) {
  const constraints = (plan.constraints ?? []).map(({ anchors, distance, unit, mode }) => [packSelections(anchors), distance, unit, mode]);
  const nearby = plan.nearby ? [packSelections(plan.nearby.anchors), plan.nearby.distance, plan.nearby.unit] : null;
  return trimmed([plan.scope, plan.output, packSelections(plan.targets), constraints, plan.place ?? null, plan.limit ?? null, nearby]);
}

function toBase64Url(text) {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text) {
  if (!/^[\w-]+$/.test(text)) throw new Error('Not base64url');
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, char => char.charCodeAt(0)));
}

const list = value => Array.isArray(value) ? value : null;

function unpackSelections(selections) {
  return list(selections)?.map(selection => ({
    type: list(selection)?.[0],
    filters: list(list(selection)?.[1])?.map(filter => {
      const [key, op, value = null, end = null] = list(filter) ?? [];
      return { key, op: Object.hasOwn(opNames, op) ? opNames[op] : null, value, end };
    }) ?? null
  })) ?? null;
}

// The clue plan in a link, rebuilt field by field and checked by the same rules as an assistant's plan, or null.
export function readSharedPlan(text) {
  if (typeof text !== 'string' || !text || text.length > maxPlanLength) return null;
  try {
    const packed = list(JSON.parse(fromBase64Url(text)));
    if (!packed) return null;
    const [scope, output, targets, constraints = [], place = null, limit = null, nearby = null] = packed;
    const plan = {
      scope,
      place,
      targets: unpackSelections(targets),
      nearby: nearby == null ? null : { anchors: unpackSelections(list(nearby)?.[0]), distance: list(nearby)?.[1], unit: list(nearby)?.[2] },
      constraints: list(constraints)?.map(item => ({
        anchors: unpackSelections(list(item)?.[0]), distance: list(item)?.[1], unit: list(item)?.[2], mode: list(item)?.[3]
      })) ?? null,
      output,
      limit
    };
    validatePlan(plan);
    return plan;
  } catch {
    return null;
  }
}

// The clue plan as a link will carry it, or null when the plan is incomplete, invalid or too long to share.
export function shareablePlan(plan) {
  try {
    return readSharedPlan(encodeSharedPlan(plan));
  } catch {
    return null;
  }
}

export function encodeSharedPlan(plan) {
  return toBase64Url(JSON.stringify(packPlan(plan)));
}

// Builds the hash. source is the query, which a clue plan replaces when clues is given; view is the map view;
// state, when given, is the rest of the view: { basemap, wayback, daily, timeMachine, fire, heat, pin, world }.
// A link with a basemap (b) is a full view, so settings it leaves out mean off or default.
export function buildShareHash(source, { lat, lng, zoom }, state = null, clues = null) {
  const params = new URLSearchParams();
  if (clues) {
    params.set('c', encodeSharedPlan(clues));
    if (state?.world) params.set('s', 'world');
  } else {
    params.set('q', source);
  }
  params.set('map', [Math.round(zoom), lat.toFixed(5), lng.toFixed(5)].join('/'));
  if (!state) return '#' + params.toString();
  params.set('b', state.basemap);
  if (state.basemap === 'wayback' && state.wayback != null && state.wayback !== 'auto') params.set('wb', String(state.wayback));
  if (state.basemap === 'daily' && state.daily) {
    const code = Object.keys(dailyCodes).find(key => dailyCodes[key] === state.daily.layer) ?? 'modis';
    params.set('d', state.daily.day ? `${code}/${state.daily.day}` : code);
  }
  if (state.timeMachine) params.set('tm', `${state.timeMachine.mode}/${state.timeMachine.day}`);
  if (state.fire) params.set('f', state.fire.day && state.fire.day !== 'follow' ? `${state.fire.sensor}/${state.fire.day}` : state.fire.sensor);
  if (state.heat != null) params.set('h', state.heat ? '1' : '0');
  if (state.pin) params.set('p', `${state.pin.lat.toFixed(5)}/${state.pin.lng.toFixed(5)}`);
  return '#' + params.toString();
}

function readTimeMachine(text, now) {
  const [mode, day, extra] = text.split('/');
  if (extra !== undefined || !shareHistoryModes.includes(mode)) return undefined;
  try {
    historyTimestamp(day, now);
    return { mode, day };
  } catch {
    return undefined;
  }
}

function readFire(text) {
  const [sensor, day = 'follow', extra] = text.split('/');
  if (extra !== undefined || !fireSensors.some(item => item.id === sensor) || !fireDayChoices.includes(day)) return undefined;
  return { sensor, day };
}

// A day that is not a real date falls back to following the time machine, on the same layer.
function readDaily(text) {
  const [code, day, extra] = text.split('/');
  if (extra !== undefined || !Object.hasOwn(dailyCodes, code)) return undefined;
  return { layer: dailyCodes[code], day: day === undefined ? null : readDay(day) };
}

function readRelease(text) {
  return /^\d{1,9}$/.test(text) && Number(text) > 0 ? Number(text) : undefined;
}

// Reads the rest of a full-view link. A missing key means off or default (null, or 'auto' for the Wayback
// release); a key with a bad value is left out (undefined), so the app keeps its current setting for it.
function readState(params, now) {
  const optional = (key, read, absent = null) => params.has(key) ? read(params.get(key)) : absent;
  const named = params.get('b');
  const basemap = legacyBasemap(named);
  const heat = params.get('h');
  const state = {
    basemap: shareBasemaps.includes(basemap) ? basemap : undefined,
    // An old Satellite link has no release, so it opens the Wayback release that follows the time machine.
    wayback: named === 'satellite' ? 'auto' : optional('wb', readRelease, 'auto'),
    daily: optional('d', readDaily),
    timeMachine: optional('tm', text => readTimeMachine(text, now)),
    fire: optional('f', readFire),
    heat: heat === '1' ? true : heat === '0' ? false : undefined,
    pin: optional('p', text => readPoint(text) ?? undefined)
  };
  for (const key of Object.keys(state)) if (state[key] === undefined) delete state[key];
  return state;
}

// Reads a share hash into { query, clues, world, view, state }, or null when it holds no query or clue plan.
// Older links carry only q and map, so their state is null and nothing else in the view changes.
export function parseShareHash(hash, { now = new Date() } = {}) {
  if (typeof hash !== 'string' || !hash.startsWith('#')) return null;
  const params = new URLSearchParams(hash.slice(1));
  const clues = params.has('c') ? readSharedPlan(params.get('c')) : null;
  const source = params.get('q');
  const query = !clues && source?.trim() && source.length <= maxQueryLength ? source : null;
  if (!clues && !query) return null;
  const parts = (params.get('map') || '').split('/');
  const [zoom, lat, lng] = parts.length === 3 && parts.every(part => decimal.test(part)) ? parts.map(Number) : [];
  const view = Number.isInteger(zoom) && zoom >= 2 && zoom <= 19 &&
    Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180
    ? { lat, lng, zoom } : null;
  return {
    query,
    clues,
    world: Boolean(clues) && params.get('s') === 'world',
    view,
    state: params.has('b') ? readState(params, now) : null
  };
}
