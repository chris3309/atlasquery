const anchorLimit = 1000;
const metersPerDegree = Math.PI * 6371008.8 / 180;
const isPoint = point => Number.isFinite(point?.lat) && Number.isFinite(point?.lon);
const longitudeOffset = (longitude, origin) => ((longitude - origin + 540) % 360) - 180;

export function appendClueRanking(query, ranking = []) {
  if (!ranking.length) return query;
  const blocks = ranking.map(({ name, radius, anchorBox }, index) => [
    `nwr.${name}(around.hits:${Number(radius.toFixed(6))})->.score${index};`,
    `.score${index} out count;`,
    `.score${index} out geom(${anchorBox}) ${anchorLimit};`
  ].join('\n'));
  return [query, ...blocks].join('\n');
}

function paths(item) {
  if (isPoint(item)) return [[item]];
  if (item.geometry?.some(isPoint)) return [item.geometry];
  if (Array.isArray(item.members)) {
    const members = item.members.flatMap(member => paths(member));
    if (members.length) return members;
  }
  return isPoint(item.center) ? [[item.center]] : [];
}

function candidatePoint(item) {
  if (isPoint(item)) return item;
  if (isPoint(item.center)) return item.center;
  const points = paths(item).flat().filter(isPoint);
  if (!points.length) return null;
  const origin = points[0].lon;
  let south = Infinity;
  let west = Infinity;
  let north = -Infinity;
  let east = -Infinity;
  for (const point of points) {
    const offset = longitudeOffset(point.lon, origin);
    south = Math.min(south, point.lat);
    north = Math.max(north, point.lat);
    west = Math.min(west, offset);
    east = Math.max(east, offset);
  }
  return { lat: (south + north) / 2, lon: longitudeOffset(origin + (west + east) / 2, 0) };
}

function segments(anchors) {
  const edges = [];
  for (const item of anchors) {
    for (const path of paths(item)) {
      let previous;
      for (const point of path) {
        if (isPoint(point)) {
          edges.push([previous ?? point, point]);
          previous = point;
        } else {
          previous = undefined;
        }
      }
    }
  }
  return edges;
}

function nearestDistance(point, edges, radius) {
  const metersPerLongitude = metersPerDegree * Math.cos(point.lat * Math.PI / 180);
  let best = radius * radius;
  for (const [start, end] of edges) {
    const ay = (start.lat - point.lat) * metersPerDegree;
    const by = (end.lat - point.lat) * metersPerDegree;
    if ((ay > radius && by > radius) || (ay < -radius && by < -radius)) continue;
    const ax = longitudeOffset(start.lon, point.lon) * metersPerLongitude;
    const bx = ax + longitudeOffset(end.lon, start.lon) * metersPerLongitude;
    const dx = bx - ax;
    const dy = by - ay;
    const length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length)) : 0;
    best = Math.min(best, (ax + t * dx) ** 2 + (ay + t * dy) ** 2);
    if (best === 0) break;
  }
  return Math.sqrt(best);
}

export function readClueRanking(response, ranking = []) {
  const scores = new Map();
  if (!ranking.length) return { result: response, scores, unavailable: false };

  // A count precedes every anchor block. A truncated response can end after
  // any count, so strip every block even when it cannot be used for ranking.
  const firstMarker = response.elements.findIndex(item => item.type === 'count');
  if (firstMarker < 0) return { result: response, scores, unavailable: response.elements.length > 0 };

  const result = { ...response, elements: response.elements.slice(0, firstMarker) };
  if (!result.elements.length) return { result, scores, unavailable: false };
  const blocks = [];
  for (const item of response.elements.slice(firstMarker)) {
    if (item.type === 'count') {
      const total = item.tags?.total;
      blocks.push({ total: /^\d+$/.test(String(total)) ? Number(total) : -1, anchors: [] });
    } else {
      blocks.at(-1).anchors.push(item);
    }
  }

  if (blocks.length !== ranking.length || blocks.some(({ anchors, total }) => total !== anchors.length)) {
    return { result, scores, unavailable: true };
  }

  const clues = blocks.map(({ anchors }, index) => ({ edges: segments(anchors), radius: ranking[index].radius }));
  if (clues.some(({ edges }) => !edges.length)) return { result, scores, unavailable: true };
  for (const item of result.elements) {
    const point = candidatePoint(item);
    if (!point) continue;
    const sum = clues.reduce((total, { edges, radius }) => total + 1 - nearestDistance(point, edges, radius) / radius, 0);
    scores.set(`${item.type}/${item.id}`, 100 * sum / clues.length);
  }
  return { result, scores, unavailable: scores.size < result.elements.length };
}
