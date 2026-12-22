// Travel-time areas: how far you can walk, cycle or drive from a point in a number of minutes, from the free
// Valhalla routing service on OpenStreetMap roads and paths, and the Overpass poly: filter that limits a search
// to that area. Pure functions, so they run in Node; reach-tool.js wires them to the map.

// The public Valhalla server run for the OpenStreetMap community (FOSSGIS). It needs no key and is meant for light use.
export const valhallaServer = 'https://valhalla1.openstreetmap.de';
export const valhallaAttribution = 'Travel times: Valhalla on OpenStreetMap data (FOSSGIS)';

export const reachModes = {
  walk: { costing: 'pedestrian', noun: 'walk', label: 'Walk' },
  bike: { costing: 'bicycle', noun: 'bike ride', label: 'Bike' },
  drive: { costing: 'auto', noun: 'drive', label: 'Drive' }
};
export const maxMinutes = 60;
// Points kept in the search outline. Each ({{bbox}}) in a query becomes a copy of the outline, so it stays short
// enough for several statements to fit in Overpass's 30,000 characters.
export const maxOutlinePoints = 120;

// Whole minutes from 1 to 60, from text such as "15", "15 min" or "1 h".
export function parseMinutes(text) {
  const match = /^\s*(\d+(?:[.,]\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)?\s*$/i.exec(String(text ?? ''));
  if (!match) return { error: 'Enter a travel time in minutes, such as 15.' };
  const amount = Number(match[1].replace(',', '.'));
  const minutes = Math.round(/^h/i.test(match[2] ?? '') ? amount * 60 : amount);
  if (!(minutes >= 1 && minutes <= maxMinutes)) return { error: `Choose a travel time from 1 to ${maxMinutes} minutes.` };
  return { value: minutes };
}

// "15 min walk", "1 h drive".
export function reachLabel(mode, minutes) {
  const time = minutes === 60 ? '1 h' : `${minutes} min`;
  return `${time} ${reachModes[mode]?.noun ?? 'trip'}`;
}

// The Valhalla isochrone request as a GET link, which a browser sends without a CORS preflight.
// generalize (metres) and denoise smooth the outline and drop specks Valhalla would otherwise return.
export function isochroneUrl(origin, mode, minutes, server = valhallaServer) {
  const costing = reachModes[mode]?.costing;
  if (!costing) throw new Error('Choose walk, bike or drive.');
  if (!(Math.abs(origin?.lat) <= 90) || !Number.isFinite(origin?.lon)) throw new Error('Choose a starting point on the map.');
  const request = {
    locations: [{ lat: Number(origin.lat.toFixed(6)), lon: Number(wrapLon(origin.lon).toFixed(6)) }],
    costing,
    contours: [{ time: minutes }],
    polygons: true,
    denoise: 0.3,
    generalize: 20
  };
  return `${server}/isochrone?json=${encodeURIComponent(JSON.stringify(request))}`;
}

function wrapLon(lon) {
  return ((lon + 180) % 360 + 360) % 360 - 180;
}

const validPosition = position => Array.isArray(position) && Number.isFinite(position[0]) && Number.isFinite(position[1]) && Math.abs(position[1]) <= 90;

// Area in square degrees of a [lon, lat] ring by the shoelace formula, only to compare the pieces of one answer.
function planarArea(ring) {
  let sum = 0;
  for (let index = 0; index < ring.length; index++) {
    const [x1, y1] = ring[index];
    const [x2, y2] = ring[(index + 1) % ring.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

// Reads Valhalla's GeoJSON answer. Returns the outer ring of the largest piece as [{ lat, lon }] (without the
// closing repeat), how many holes it has and how many smaller separate pieces were left out, since Overpass's
// poly: filter takes one outline. Throws an Error with a readable message when the answer has no area.
export function readIsochrone(answer) {
  if (answer?.error || answer?.error_code) {
    const reason = String(answer.error ?? '').trim();
    if (/no suitable edges|no path|unreachable/i.test(reason)) throw new Error('No road or path near the starting point. Move it onto a street.');
    throw new Error(`The travel time service could not draw this area${reason ? `: ${reason.slice(0, 160)}` : ''}.`);
  }
  const pieces = [];
  for (const feature of answer?.features ?? []) {
    const { type, coordinates } = feature?.geometry ?? {};
    if (type === 'Polygon') pieces.push(coordinates);
    else if (type === 'MultiPolygon') pieces.push(...(coordinates ?? []));
  }
  const usable = pieces
    .map(rings => ({ outer: (rings?.[0] ?? []).filter(validPosition), holes: Math.max(0, (rings?.length ?? 1) - 1) }))
    .filter(piece => piece.outer.length >= 4);
  if (!usable.length) throw new Error('The travel time service returned no area for this starting point.');
  usable.sort((a, b) => planarArea(b.outer) - planarArea(a.outer));
  const [largest] = usable;
  const ring = largest.outer.map(([lon, lat]) => ({ lat, lon }));
  const first = ring[0];
  const last = ring.at(-1);
  if (first.lat === last.lat && first.lon === last.lon) ring.pop();
  const lons = ring.map(point => point.lon);
  if (Math.max(...lons) - Math.min(...lons) > 180) throw new Error('This area crosses the 180° meridian, which the search outline cannot follow.');
  return { ring, holes: largest.holes, dropped: usable.length - 1 };
}

// Distance in degrees (latitude-scaled longitude) from a point to a segment, for simplifying the outline.
function offset(point, start, end, scale) {
  const x = (point.lon - start.lon) * scale;
  const y = point.lat - start.lat;
  const dx = (end.lon - start.lon) * scale;
  const dy = end.lat - start.lat;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, (x * dx + y * dy) / length)) : 0;
  return Math.hypot(x - t * dx, y - t * dy);
}

function douglasPeucker(points, tolerance, scale) {
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let worst = -1;
    let index = -1;
    for (let at = first + 1; at < last; at++) {
      const distance = offset(points[at], points[first], points[last], scale);
      if (distance > worst) {
        worst = distance;
        index = at;
      }
    }
    if (index > 0 && worst > tolerance) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, at) => keep[at]);
}

// Simplifies a ring to at most maxPoints points, keeping its shape as closely as that allows: Douglas–Peucker
// with the smallest tolerance that fits. The ring is split at its farthest point from the first, so both
// halves keep their ends.
export function simplifyRing(ring, maxPoints = maxOutlinePoints) {
  if (ring.length <= maxPoints) return ring.slice();
  const scale = Math.cos(ring.reduce((sum, point) => sum + point.lat, 0) / ring.length * Math.PI / 180);
  let far = 0;
  ring.forEach((point, index) => {
    if (offset(point, ring[0], ring[0], scale) > offset(ring[far], ring[0], ring[0], scale)) far = index;
  });
  const simplify = tolerance => {
    const one = douglasPeucker(ring.slice(0, far + 1), tolerance, scale);
    const two = douglasPeucker([...ring.slice(far), ring[0]], tolerance, scale);
    return [...one, ...two.slice(1, -1)];
  };
  let low = 0;
  let high = 1;
  while (simplify(high).length > maxPoints) high *= 2;
  for (let step = 0; step < 30; step++) {
    const middle = (low + high) / 2;
    if (simplify(middle).length > maxPoints) low = middle;
    else high = middle;
  }
  return simplify(high);
}

// [south, west, north, east] around a ring.
export function ringBounds(ring) {
  const lats = ring.map(point => point.lat);
  const lons = ring.map(point => point.lon);
  return [Math.min(...lats), Math.min(...lons), Math.max(...lats), Math.max(...lons)];
}

// The Overpass QL poly: filter for a ring: latitude and longitude pairs separated by spaces, to about a metre.
export function polyFilter(ring) {
  const number = value => String(Number(value.toFixed(5)));
  return `poly:"${ring.map(point => `${number(point.lat)} ${number(point.lon)}`).join(' ')}"`;
}

// Everything a search needs to stay inside an area: the filter for each ({{bbox}}), the box for [bbox:{{bbox}}]
// settings and for choosing a server, and a label for messages.
export function searchArea(ring, { mode, minutes, from = '' } = {}) {
  const outline = simplifyRing(ring);
  return {
    filter: polyFilter(outline),
    bounds: ringBounds(ring),
    points: outline.length,
    label: reachLabel(mode, minutes),
    from
  };
}

// The text Copy puts on the clipboard: what the area is, its start, and the outline as WKT, which GIS tools read.
export function reachText({ ring, mode, minutes, origin, from }) {
  const number = value => String(Number(value.toFixed(6)));
  const closed = [...ring, ring[0]];
  return [
    `${reachLabel(mode, minutes)} from ${number(origin.lat)}, ${number(wrapLon(origin.lon))}${from ? ` (${from})` : ''}`,
    `POLYGON((${closed.map(point => `${number(point.lon)} ${number(point.lat)}`).join(', ')}))`,
    valhallaAttribution
  ].join('\n');
}
