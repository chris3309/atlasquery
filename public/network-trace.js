// Network tracer: follows a power line, pipeline, railway or waterway outward, one Overpass request per
// step, through ways of the same kind that share a node with the ways found in the step before. Power
// traces also note the substations and plants the lines end in, and railway traces the stations on them.
// Everything here is pure: the query builder, the breadth-first state, the stopping rules and the
// station checks run in Node on fixture Overpass JSON. network-trace-layer.js draws the trace and runs it.
import { formatLength, inverse } from './measure.js';

const powerLines = ['line', 'cable', 'minor_line'];
const powerStations = ['substation', 'plant'];
const powerSupports = ['tower', 'pole'];
const railLines = ['rail', 'light_rail', 'subway', 'tram', 'narrow_gauge'];
const railStations = ['station', 'halt'];
const waterLines = ['river', 'stream', 'canal'];

export const traceKinds = {
  power: { label: 'Power network', key: 'power', values: powerLines, filters: ['voltage', 'operator'], stations: 'power' },
  pipeline: { label: 'Pipeline', key: 'man_made', values: ['pipeline'], filters: ['operator', 'substance'], stations: null },
  railway: { label: 'Railway', key: 'railway', values: railLines, filters: ['name', 'operator'], stations: 'railway' },
  waterway: { label: 'Waterway', key: 'waterway', values: waterLines, filters: ['name'], stations: null }
};

// Filters that are on when a trace starts: a river keeps to its own name, which is what people mean by
// tracing it, instead of climbing every tributary. The others start off and can be ticked in the panel.
export const defaultFilters = { waterway: ['name'] };

export const traceLimits = Object.freeze({
  // Requests in one round; Trace further starts another round.
  maxSteps: 8,
  // New ways in one round, and the most ways any one request may return.
  roundWays: 600,
  stepLimit: 400,
  // Hard limits for the whole trace, so the map stays responsive.
  maxWays: 3000,
  maxLength: 5000000,
  // Stations returned by one request, and station outlines searched for lines in one request.
  stationLimit: 100,
  stationBoxes: 6
});

// How close a line's end must come to a station to count as ending in it. A railway station is often
// a node beside the tracks rather than on them, so it counts within `railway` meters of a track.
export const reach = Object.freeze({ outline: 60, point: 150, railway: 50 });

// How many levels of child relations a waterway relation start is expanded through: a river's
// relation can hold only the relations of its sections, which in turn hold the ways.
const relationDepth = 3;

const has = (list, value) => list.includes(value);

// What a result is in a network: { kind, role } with role 'line', 'station' or 'support', or null.
export function traceKind(tags = {}) {
  if (!tags || typeof tags !== 'object') return null;
  if (has(powerLines, tags.power)) return { kind: 'power', role: 'line' };
  if (has(powerStations, tags.power)) return { kind: 'power', role: 'station' };
  if (has(powerSupports, tags.power)) return { kind: 'power', role: 'support' };
  if (tags.man_made === 'pipeline') return { kind: 'pipeline', role: 'line' };
  if (has(railLines, tags.railway)) return { kind: 'railway', role: 'line' };
  if (has(waterLines, tags.waterway)) return { kind: 'waterway', role: 'line' };
  return null;
}

export function isTraceWay(kind, element) {
  const definition = traceKinds[kind];
  return element?.type === 'way' && has(definition.values, element.tags?.[definition.key]);
}

function isStation(kind, element) {
  const tags = element?.tags ?? {};
  if (traceKinds[kind].stations === 'power') return has(powerStations, tags.power);
  if (traceKinds[kind].stations === 'railway') return element.type === 'node' && has(railStations, tags.railway);
  return false;
}

const validPoint = point => Number.isFinite(point?.lat) && Number.isFinite(point?.lon) && Math.abs(point.lat) <= 90;

function closedRing(points) {
  if (points.length < 4) return null;
  const [first, last] = [points[0], points.at(-1)];
  return first.lat === last.lat && first.lon === last.lon ? points : null;
}

function boundsOf(points) {
  if (!points.length) return null;
  let [south, west, north, east] = [90, 180, -90, -180];
  for (const { lat, lon } of points) {
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  return { south, west, north, east };
}

// A station's location from an Overpass element: a node's point, a closed way's outline from out geom,
// or a relation's bounding box from out bb or out geom. Results searched with out center only have a
// center, which places the marker but is not enough to find the lines inside the station.
export function stationFromElement(element) {
  if (!element || !Number.isInteger(element.id)) return null;
  const tags = element.tags ?? {};
  const geometry = Array.isArray(element.geometry) ? element.geometry.filter(validPoint) : [];
  const ring = element.type === 'way' ? closedRing(geometry) : null;
  let bounds = null;
  let point = null;
  if (element.type === 'node' && validPoint(element)) point = { lat: element.lat, lon: element.lon };
  if (ring) bounds = boundsOf(ring);
  else if (element.bounds && ['minlat', 'minlon', 'maxlat', 'maxlon'].every(key => Number.isFinite(element.bounds[key]))) {
    bounds = { south: element.bounds.minlat, west: element.bounds.minlon, north: element.bounds.maxlat, east: element.bounds.maxlon };
  }
  if (!point && validPoint(element.center)) point = { lat: element.center.lat, lon: element.center.lon };
  if (!point && bounds) point = { lat: (bounds.south + bounds.north) / 2, lon: (bounds.west + bounds.east) / 2 };
  if (!point) return null;
  return {
    key: `${element.type}/${element.id}`,
    type: element.type,
    id: element.id,
    tags,
    name: tags.name || tags['name:en'] || '',
    point,
    ring,
    bounds,
    // A way or relation without its outline or box: the tracer fetches it before the first step.
    located: element.type === 'node' || Boolean(ring || bounds)
  };
}

// Where a trace can start from a result, or null when the result is not part of a network.
// A line starts from the way (or a waterway relation's member ways), a tower or pole from the lines
// hung on it, and a substation or plant from the lines that end inside it.
export function traceSeed(item) {
  const found = traceKind(item?.tags);
  if (!found) return null;
  if (!['node', 'way', 'relation'].includes(item.type) || !Number.isInteger(item.id) || item.id <= 0) return null;
  if (found.role === 'support' && item.type !== 'node') return null;
  if (found.role === 'line' && item.type === 'node') return null;
  const station = found.role === 'station' ? stationFromElement(item) : null;
  if (found.role === 'station' && !station && item.type === 'node') return null;
  return {
    ...found,
    type: item.type,
    id: item.id,
    key: `${item.type}/${item.id}`,
    tags: { ...item.tags },
    name: item.tags.name || item.tags['name:en'] || '',
    station: station ?? (found.role === 'station' ? { key: `${item.type}/${item.id}`, type: item.type, id: item.id, tags: { ...item.tags }, name: item.tags.name || '', point: null, ring: null, bounds: null, located: false } : null)
  };
}

export function voltages(value) {
  return String(value ?? '').split(';').map(part => part.trim()).filter(Boolean);
}

export function formatVoltage(value) {
  return voltages(value).map(part => {
    if (!/^\d+(?:\.\d+)?$/.test(part)) return part;
    const volts = Number(part);
    return volts >= 1000 ? `${(volts / 1000).toLocaleString('en-US', { maximumFractionDigits: 1 })} kV` : `${volts} V`;
  }).join(', ');
}

const filterLabels = { voltage: 'Same voltage', operator: 'Same operator', name: 'Same name', substance: 'Same substance' };

// The filters a trace from this seed can use, from the seed's own tags. Each is { key, label, value }.
export function filterChoices(seed) {
  if (!seed) return [];
  return traceKinds[seed.kind].filters
    .filter(key => String(seed.tags?.[key] ?? '').trim())
    .map(key => ({ key, label: filterLabels[key], value: String(seed.tags[key]).trim(), shown: key === 'voltage' ? formatVoltage(seed.tags[key]) : String(seed.tags[key]).trim() }));
}

// An Overpass QL string literal. Control characters never belong in a tag filter, so they are dropped.
export function qlString(value) {
  const text = String(value).replace(/[\u0000-\u001f\u007f]/g, '');
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function regexLiteral(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// One tag filter. Voltage matches a line that shares any of the seed's voltages, since lines and
// substations often list several ("345000;138000"); other keys match the exact value.
export function tagFilter(key, value) {
  if (key === 'voltage') {
    const parts = voltages(value);
    if (!parts.length) return '';
    return `[voltage~${qlString(`(^|;) *(${parts.map(regexLiteral).join('|')}) *(;|$)`)}]`;
  }
  return `[${qlString(key)}=${qlString(value)}]`;
}

export function wayFilter(kind, filters = {}) {
  const definition = traceKinds[kind];
  const base = definition.values.length === 1
    ? `[${qlString(definition.key)}=${qlString(definition.values[0])}]`
    : `[${definition.key}~"^(${definition.values.join('|')})$"]`;
  const extra = definition.filters.filter(key => filters[key] != null && String(filters[key]).trim()).map(key => tagFilter(key, filters[key]));
  return base + extra.join('');
}

const ids = list => [...new Set(list)].join(',');
const coordinate = value => Number(value.toFixed(6));

// A station's outline box, a little larger so lines ending on its fence are found.
export function stationBox(station, padMeters = reach.outline) {
  const bounds = station.bounds ?? (station.point && { south: station.point.lat, north: station.point.lat, west: station.point.lon, east: station.point.lon });
  if (!bounds) return null;
  const pad = (station.bounds ? padMeters : reach.point) / 111320;
  const lonPad = pad / Math.max(0.05, Math.cos((bounds.south + bounds.north) / 2 * Math.PI / 180));
  return [bounds.south - pad, bounds.west - lonPad, bounds.north + pad, bounds.east + lonPad].map(coordinate);
}

// The Overpass QL for one step. `frontier` holds the ways found last step, tower or pole node ids, a
// waterway relation, and station boxes to search for lines. Every way already traced is subtracted on
// the server, so the output, capped at `limit` + 1 so a cut-off answer can be told apart, holds only new
// ways. The ids go in the POST body; at most `maxWays` (3,000) of them is a few tens of kilobytes.
export function buildStepQuery({ kind, frontier, exclude = [], filters = {}, limit = traceLimits.stepLimit, stationLimit = traceLimits.stationLimit, timeout = 25 }) {
  const definition = traceKinds[kind];
  if (!definition) throw new Error(`Unknown network kind: ${kind}`);
  const filter = wayFilter(kind, filters);
  const lines = [`[out:json][timeout:${timeout}];`];
  const parts = [];
  if (frontier.ways?.length) {
    lines.push(`way(id:${ids(frontier.ways)})->.fw;`, 'node(w.fw)->.fn;');
    parts.push(`way(bn.fn)${filter};`);
  }
  if (frontier.nodes?.length) {
    lines.push(`node(id:${ids(frontier.nodes)})->.sn;`);
    parts.push(`way(bn.sn)${filter};`);
  }
  if (frontier.relations?.length) {
    lines.push(`rel(id:${ids(frontier.relations)})->.fr;`);
    for (let level = 0; level < relationDepth; level++) lines.push('(.fr; rel(r.fr););->.fr;');
    parts.push(`way(r.fr)${filter};`);
  }
  for (const box of frontier.boxes ?? []) parts.push(`way(${box.join(',')})${filter};`);
  if (!parts.length) throw new Error('The trace has nothing left to follow.');
  lines.push(`(${parts.join(' ')})->.near;`);
  if (exclude.length) lines.push(`way(id:${ids(exclude)})->.seen;`, '(.near; - .seen;)->.next;');
  else lines.push('.near->.next;');
  lines.push(`.next out geom ${limit + 1};`);
  // The station searches run around all of .next, which on a cut-off step holds more ways than were
  // output. Overpass QL cannot cut a set down to the ways it printed, so stations near ways left out
  // come back too; they wait as candidates and count once a traced way reaches them. On a cut-off step
  // with more than `stationLimit` stations near .next, a station near a kept way can be crowded out.
  if (definition.stations === 'power') {
    const station = `[power~"^(${powerStations.join('|')})$"]`;
    lines.push(
      `(node(around.next:${reach.point})${station}; way(around.next:${reach.outline})${station};)->.st;`,
      `.st out geom ${stationLimit};`,
      `rel(around.next:${reach.outline})${station}->.sr;`,
      '.sr out bb 20;'
    );
  } else if (definition.stations === 'railway') {
    lines.push(`node(around.next:${reach.railway})[railway~"^(${railStations.join('|')})$"]->.st;`, `.st out ${stationLimit};`);
  }
  return lines.join('\n');
}

// The query that fetches a station's outline when the result only had a center.
export function buildGeometryQuery(station) {
  return station.type === 'relation'
    ? `[out:json][timeout:25];\nrel(id:${station.id});\nout bb;`
    : `[out:json][timeout:25];\nway(id:${station.id});\nout geom;`;
}

// Meters between two nearby points, on a local flat projection. Good to well under 1% at station scale.
function nearMeters(a, b) {
  const x = (b.lon - a.lon) * Math.cos((a.lat + b.lat) / 2 * Math.PI / 180) * 111320;
  const y = (b.lat - a.lat) * 110574;
  return Math.hypot(x, y);
}

function segmentMeters(point, a, b) {
  const scale = Math.cos(point.lat * Math.PI / 180) * 111320;
  const [px, py] = [point.lon * scale, point.lat * 110574];
  const [ax, ay] = [a.lon * scale, a.lat * 110574];
  const [bx, by] = [b.lon * scale, b.lat * 110574];
  const [dx, dy] = [bx - ax, by - ay];
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function insideRing(point, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i], ring[j]];
    if ((a.lat > point.lat) !== (b.lat > point.lat) && point.lon < (b.lon - a.lon) * (point.lat - a.lat) / (b.lat - a.lat) + a.lon) inside = !inside;
  }
  return inside;
}

// Whether a point is in a station or within `meters` of it.
export function nearStation(point, station, meters = reach.outline) {
  if (station.ring) {
    if (insideRing(point, station.ring)) return true;
    for (let index = 1; index < station.ring.length; index++) {
      if (segmentMeters(point, station.ring[index - 1], station.ring[index]) <= meters) return true;
    }
    return false;
  }
  if (station.bounds) {
    const pad = meters / 111320;
    const lonPad = pad / Math.max(0.05, Math.cos(point.lat * Math.PI / 180));
    const { south, west, north, east } = station.bounds;
    return point.lat >= south - pad && point.lat <= north + pad && point.lon >= west - lonPad && point.lon <= east + lonPad;
  }
  return station.point ? nearMeters(point, station.point) <= Math.max(meters, reach.point) : false;
}

export function endpoints(way) {
  const geometry = way.geometry ?? [];
  return geometry.length ? [geometry[0], geometry.at(-1)] : [];
}

// Whether the traced ways reach a station: a railway station is a node on the track or within
// `reach.railway` meters of it, and a substation or plant counts when a line ends inside it or within a
// short distance of its outline or point.
export function stationReached(station, ways, kind = 'power') {
  if (kind === 'railway') {
    for (const way of ways) {
      if (way.nodes?.includes(station.id) && station.type === 'node') return true;
      const geometry = way.geometry ?? [];
      if (!station.point || !geometry.length) continue;
      if (nearMeters(geometry[0], station.point) <= reach.railway) return true;
      for (let index = 1; index < geometry.length; index++) {
        if (segmentMeters(station.point, geometry[index - 1], geometry[index]) <= reach.railway) return true;
      }
    }
    return false;
  }
  for (const way of ways) {
    for (const point of endpoints(way)) if (nearStation(point, station)) return true;
  }
  return false;
}

export function wayLength(geometry) {
  let total = 0;
  for (let index = 1; index < geometry.length; index++) total += inverse(geometry[index - 1], geometry[index]).distance;
  return total;
}

// A new trace. `filters` maps filter keys to the seed's values; `options` can lower or raise the limits,
// set `throughStations` to keep tracing out of each substation a power line ends in, and give `origin`,
// the seed's [lat, lon], which picks the Overpass server before anything is traced.
export function createTrace(seed, { filters = {}, throughStations = false, limits = {}, origin = null } = {}) {
  if (!seed) throw new Error('This result is not part of a network the tracer can follow.');
  const frontier = { ways: [], nodes: [], relations: [], stations: [] };
  if (seed.role === 'line' && seed.type === 'way') frontier.ways.push(seed.id);
  else if (seed.role === 'line') frontier.relations.push(seed.id);
  else if (seed.role === 'support') frontier.nodes.push(seed.id);
  else frontier.stations.push(seed.station.key);
  const state = {
    seed,
    origin: Array.isArray(origin) && origin.every(Number.isFinite) ? origin : null,
    kind: seed.kind,
    filters,
    throughStations: Boolean(throughStations),
    limits: { ...traceLimits, ...limits },
    ways: new Map(),
    stations: new Map(),
    candidates: new Map(),
    // Candidate stations already checked against every way traced so far.
    checked: new Set(),
    expanded: new Set(),
    frontier,
    // Ways found on cut-off steps, followed once the frontier they came from has been drained.
    deferred: [],
    stationQueue: [],
    step: 0,
    round: 1,
    roundSteps: 0,
    roundAdded: 0,
    requests: 0,
    length: 0,
    truncated: false,
    stopReason: null,
    pending: null,
    needsGeometry: seed.role === 'station' && !seed.station.located
  };
  if (seed.role === 'station' && seed.station.located) {
    state.stations.set(seed.station.key, { ...seed.station, start: true, step: 0 });
    state.expanded.add(seed.station.key);
  }
  return state;
}

function frontierEmpty(state) {
  const { ways, nodes, relations, stations } = state.frontier;
  return !ways.length && !nodes.length && !relations.length && !stations.length && !state.stationQueue.length;
}

// Why the trace cannot take another step right now, or null when it can.
export function stopReason(state) {
  const { limits } = state;
  if (frontierEmpty(state)) return 'complete';
  if (state.ways.size >= limits.maxWays) return 'ways';
  if (state.length >= limits.maxLength) return 'length';
  if (state.roundSteps >= limits.maxSteps) return 'steps';
  if (state.roundAdded >= limits.roundWays) return 'roundWays';
  return null;
}

// The next request: { query, limit, geometry } or null when the trace stops, with state.stopReason set.
export function nextQuery(state) {
  if (state.needsGeometry) {
    state.pending = { geometry: true };
    return { query: buildGeometryQuery(state.seed.station), geometry: true };
  }
  const reason = stopReason(state);
  if (reason) {
    state.stopReason = reason;
    state.pending = null;
    return null;
  }
  const { limits } = state;
  const limit = Math.max(1, Math.min(limits.stepLimit, limits.maxWays - state.ways.size, limits.roundWays - state.roundAdded));
  const expanding = [...state.frontier.stations, ...state.stationQueue].slice(0, limits.stationBoxes)
    .map(key => state.stations.get(key) ?? state.candidates.get(key)).filter(Boolean);
  const boxes = expanding.map(station => stationBox(station)).filter(Boolean);
  const frontierWays = state.frontier.ways.map(id => state.ways.get(id));
  const knownFrontier = frontierWays.every(Boolean);
  // Every traced way is subtracted on the server, so the answer holds only new ways and a cut-off
  // answer is cut off by new ways alone. The client drops any repeat anyway.
  const exclude = [...state.ways.keys()];
  const frontierNodes = knownFrontier ? new Set(frontierWays.flatMap(way => way.nodes ?? [])) : null;
  for (const id of state.frontier.nodes) frontierNodes?.add(id);
  state.pending = {
    limit,
    expanding,
    frontierNodes,
    trustServer: !knownFrontier || state.frontier.relations.length > 0
  };
  const query = buildStepQuery({
    kind: state.kind,
    frontier: { ways: state.frontier.ways, nodes: state.frontier.nodes, relations: state.frontier.relations, boxes },
    exclude,
    filters: state.filters,
    limit,
    stationLimit: limits.stationLimit
  });
  return { query, limit, geometry: false };
}

export class TraceStepError extends Error {}

// Overpass answers a query that ran out of time or memory with HTTP 200, the elements found so far
// and the error in "remark". A partial step would leave gaps that look like the network's real end.
function checkRemark(payload) {
  const remark = typeof payload?.remark === 'string' ? payload.remark : '';
  if (/error/i.test(remark)) {
    const timedOut = /timed out|timeout/i.test(remark);
    throw new TraceStepError(timedOut
      ? 'Overpass ran out of time on this step. What was traced so far is kept; try Trace further again or turn on a filter.'
      : `Overpass could not finish this step. ${remark.slice(0, 200)}`);
  }
}

function connected(way, pending) {
  if (pending.trustServer || !Array.isArray(way.nodes)) return true;
  if (way.nodes.some(id => pending.frontierNodes?.has(id))) return true;
  return pending.expanding.some(station => way.geometry.some(point => nearStation(point, station)));
}

function applyGeometry(state, payload) {
  const element = payload.elements.find(item => item.type === state.seed.station.type && item.id === state.seed.station.id);
  const station = stationFromElement(element);
  state.needsGeometry = false;
  state.pending = null;
  if (!station?.located) {
    state.frontier.stations = [];
    state.stopReason = 'complete';
    return { added: [], stations: [] };
  }
  state.seed.station = station;
  const entry = { ...station, start: true, step: 0 };
  state.stations.set(station.key, entry);
  state.expanded.add(station.key);
  // The layer draws the stations each answer returns, so the start station is returned here.
  return { added: [], stations: [entry] };
}

// Folds one Overpass answer into the trace. Returns { added, stations, truncated } with the new ways and
// stations, and moves the frontier to the new ways. The state is unchanged when the answer is an error,
// so Trace further can retry the same step.
export function applyResponse(state, payload) {
  if (!state.pending) throw new Error('No step is waiting for an answer.');
  state.requests += 1;
  if (!Array.isArray(payload?.elements)) throw new TraceStepError('Overpass returned an unexpected answer.');
  checkRemark(payload);
  if (state.pending.geometry) return applyGeometry(state, payload);
  const pending = state.pending;
  state.pending = null;
  const kind = state.kind;
  const found = payload.elements.filter(element => isTraceWay(kind, element) && Number.isInteger(element.id) && Array.isArray(element.geometry));
  const fresh = [];
  const seen = new Set();
  for (const element of found) {
    // Only ways not traced yet count toward the cut-off check: they are what filled the output cap.
    if (state.ways.has(element.id) || seen.has(element.id)) continue;
    seen.add(element.id);
    const geometry = element.geometry.filter(validPoint);
    if (geometry.length < 2) continue;
    const way = { id: element.id, tags: element.tags ?? {}, nodes: element.nodes, geometry };
    if (!connected(way, pending)) continue;
    fresh.push(way);
  }
  const kept = fresh.slice(0, pending.limit);
  // A cut-off answer that added nothing would come back the same if repeated, so it ends the step.
  const truncated = seen.size > pending.limit && kept.length > 0;
  state.step += 1;
  state.roundSteps += 1;
  state.truncated ||= seen.size > pending.limit;
  for (const way of kept) {
    way.length = wayLength(way.geometry);
    way.step = state.step;
    state.ways.set(way.id, way);
    state.length += way.length;
  }
  state.roundAdded += kept.length;

  // Stations: keep every candidate the answer returned. A candidate already checked against the ways
  // traced so far only needs checking against the new ways; one new to the trace is checked against all.
  for (const element of payload.elements) {
    if (!isStation(kind, element)) continue;
    const station = stationFromElement(element);
    if (station && !state.stations.has(station.key) && !state.candidates.has(station.key)) state.candidates.set(station.key, station);
  }
  const reached = [];
  if (kept.length) {
    let allWays = null;
    for (const [key, station] of state.candidates) {
      if (state.stations.has(key)) continue;
      const against = state.checked.has(key) ? kept : (allWays ??= [...state.ways.values()]);
      state.checked.add(key);
      if (!stationReached(station, against, kind)) continue;
      const entry = { ...station, step: state.step };
      state.stations.set(key, entry);
      state.candidates.delete(key);
      state.checked.delete(key);
      reached.push(entry);
    }
  }

  // The next frontier. A cut-off answer keeps the frontier it came from, stations searched included, so
  // the next step finds the ways left out (the ways kept now are subtracted like every traced way); the
  // ways it kept wait in `deferred` and join the frontier once that frontier's answer is complete.
  let queue = state.stationQueue;
  if (truncated) {
    state.deferred.push(...kept.map(way => way.id));
  } else {
    const searched = new Set(pending.expanding.map(station => station.key));
    for (const key of searched) state.expanded.add(key);
    queue = [...state.frontier.stations, ...queue].filter(key => !searched.has(key));
    state.frontier = { ways: [...new Set([...state.deferred, ...kept.map(way => way.id)])], nodes: [], relations: [], stations: [] };
    state.deferred = [];
  }
  if (state.throughStations && kind === 'power') {
    for (const station of reached) if (!state.expanded.has(station.key)) queue.push(station.key);
  }
  state.stationQueue = [...new Set(queue)];
  state.stopReason = null;
  return { added: kept, stations: reached, truncated };
}

// Whether Trace further can go on from where the trace stopped: there is something left to follow and
// the trace is under its hard limits.
export function canContinue(state) {
  if (!state || frontierEmpty(state)) return false;
  if (state.ways.size >= state.limits.maxWays || state.length >= state.limits.maxLength) return false;
  return state.stopReason != null;
}

// Gets the trace ready to go on. A round that used its steps or ways starts a new round.
export function traceFurther(state) {
  if (!canContinue(state)) return false;
  if (state.roundSteps >= state.limits.maxSteps || state.roundAdded >= state.limits.roundWays) {
    state.round += 1;
    state.roundSteps = 0;
    state.roundAdded = 0;
  }
  state.stopReason = null;
  return true;
}

// Turns tracing out of substations on or off. Turning it on queues the substations already reached,
// so Trace further follows the lines that leave them.
export function setThroughStations(state, on) {
  state.throughStations = Boolean(on) && state.kind === 'power';
  if (!state.throughStations) {
    state.stationQueue = [];
    return 0;
  }
  const waiting = [...state.stations.keys()].filter(key => !state.expanded.has(key) && !state.stationQueue.includes(key));
  state.stationQueue.push(...waiting);
  return waiting.length;
}

// The step count the panel shows against, which grows by a round's steps each time Trace further runs.
export function stepBudget(state) {
  return state.limits.maxSteps * state.round;
}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => {
    clearTimeout(timer);
    reject(signal.reason);
  }, { once: true });
});

// Runs steps one request at a time until the trace stops. `request(query, { signal, bounds })` returns
// Overpass JSON (overpass.js handles server fallback). Errors and aborts leave the traced ways in place;
// the caller sets stopReason to 'error' or 'stopped' and can resume with traceFurther.
export async function runTrace(state, { request, signal, onStep = () => {}, pause = 500, sleep = wait } = {}) {
  let first = true;
  for (;;) {
    const next = nextQuery(state);
    if (!next) return state.stopReason;
    if (!first) await sleep(pause, signal);
    first = false;
    onStep({ phase: 'request', state });
    const payload = await request(next.query, { signal, bounds: traceBounds(state) });
    if (signal?.aborted) throw signal.reason ?? new DOMException('Stopped', 'AbortError');
    const result = applyResponse(state, payload);
    onStep({ phase: 'step', state, result });
  }
}

// South, west, north, east of everything traced, or of the seed's origin before the first step.
export function traceBounds(state) {
  const points = [];
  for (const way of state.ways.values()) points.push(way.geometry[0], way.geometry.at(-1), way.geometry[way.geometry.length >> 1]);
  for (const station of state.stations.values()) if (station.point) points.push(station.point);
  // Before the first step, a small box around the seed, wide enough for overpass.js to place it in a region.
  if (!points.length && state.origin) {
    const [lat, lon] = state.origin;
    points.push({ lat: lat - 0.01, lon: lon - 0.01 }, { lat: lat + 0.01, lon: lon + 0.01 });
  }
  const bounds = boundsOf(points.filter(validPoint));
  return bounds ? [bounds.south, bounds.west, bounds.north, bounds.east] : null;
}

function tally(values) {
  const counts = new Map();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value)));
}

// What the trace found: way and line counts, total length, the voltages, operators and names seen,
// and the stations reached.
export function traceSummary(state) {
  const ways = [...state.ways.values()];
  const definition = traceKinds[state.kind];
  const stations = [...state.stations.values()].sort((a, b) => (b.start ? 1 : 0) - (a.start ? 1 : 0) || a.step - b.step || a.name.localeCompare(b.name));
  return {
    ways: ways.length,
    length: state.length,
    types: tally(ways.map(way => way.tags[definition.key])),
    voltages: tally(ways.flatMap(way => voltages(way.tags.voltage))).sort((a, b) => Number(b.value) - Number(a.value) || b.count - a.count),
    operators: tally(ways.map(way => way.tags.operator)),
    names: tally(ways.map(way => way.tags.name)),
    stations
  };
}

export function progressText(state, units = 'metric') {
  const ways = state.ways.size;
  return `Step ${Math.min(state.step, stepBudget(state))} of ${stepBudget(state)} · ${ways.toLocaleString('en-US')} ${ways === 1 ? 'way' : 'ways'} · ${formatLength(state.length, units, 'en-US')}`;
}

const reasons = {
  complete: 'Done: nothing else connects that matches the trace.',
  steps: 'Paused after this round of steps. Trace further continues from the ends.',
  roundWays: 'Paused after this round’s way limit. Trace further continues from the ends.',
  ways: 'Stopped at the tracer’s limit of {ways} ways.',
  length: 'Stopped at the tracer’s length limit of {length}.',
  stopped: 'Stopped. Trace further continues from where it stopped.',
  error: 'Stopped by an error. What was traced is kept; Trace further tries the step again.'
};

export function stopText(state, units = 'metric') {
  const text = reasons[state.stopReason] ?? '';
  return text.replace('{ways}', state.limits.maxWays.toLocaleString('en-US')).replace('{length}', formatLength(state.limits.maxLength, units, 'en-US'));
}

// The trace as GeoJSON: a LineString for each way and a Point for each station reached.
export function traceGeoJSON(state) {
  const features = [];
  for (const way of state.ways.values()) {
    features.push({
      type: 'Feature',
      id: `way/${way.id}`,
      properties: { osm_type: 'way', osm_id: way.id, trace_step: way.step, length_m: Math.round(way.length * 10) / 10, tags: way.tags },
      geometry: { type: 'LineString', coordinates: way.geometry.map(point => [point.lon, point.lat]) }
    });
  }
  for (const station of state.stations.values()) {
    if (!station.point) continue;
    features.push({
      type: 'Feature',
      id: station.key,
      properties: { osm_type: station.type, osm_id: station.id, station: true, trace_start: Boolean(station.start), trace_step: station.step, name: station.name || null, tags: station.tags },
      geometry: { type: 'Point', coordinates: [station.point.lon, station.point.lat] }
    });
  }
  return {
    type: 'FeatureCollection',
    attribution: '© OpenStreetMap contributors, https://www.openstreetmap.org/copyright',
    trace: {
      kind: state.kind,
      from: state.seed.key,
      filters: state.filters,
      steps: state.step,
      ways: state.ways.size,
      length_m: Math.round(state.length),
      stop: state.stopReason
    },
    features
  };
}
