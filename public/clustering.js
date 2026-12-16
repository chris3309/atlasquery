// Point clustering for the results map, in the style of supercluster: points are projected to Web
// Mercator, then merged greedily one zoom level at a time from the most detailed level down, so a
// cluster at zoom z is made of the clusters and points of zoom z + 1 that lie within `radius`
// screen pixels of each other. The index is built once per set of results; each pan or zoom only
// reads one level. Everything here is pure so it can be tested in Node.

export const clusterThreshold = 150;
export const bestFitScore = 75;
export const clusterStorageKey = 'atlas-query-clusters';

// Clustering is on unless the browser remembers it was turned off.
export function clusterPreference(value) {
  return value !== 'off';
}

const maxLatitude = 85.0511287798;

export function mercatorX(lon) {
  return lon / 360 + .5;
}

export function mercatorY(lat) {
  const sin = Math.sin(Math.max(-maxLatitude, Math.min(maxLatitude, lat)) * Math.PI / 180);
  const y = .5 - .25 * Math.log((1 + sin) / (1 - sin)) / Math.PI;
  return Math.max(0, Math.min(1, y));
}

export function unprojectX(x) {
  return (x - .5) * 360;
}

export function unprojectY(y) {
  return 360 * Math.atan(Math.exp((1 - 2 * y) * Math.PI)) / Math.PI - 90;
}

// A point counts as flagged when it is Added in a time machine comparison or, for clue searches,
// when its clue fit reaches bestFitScore. Returns null when the results carry neither, so the
// cluster rings stay plain.
export function flagKind({ scores, changes } = {}) {
  if (changes?.size) return 'added';
  if (scores?.size) return 'fit';
  return null;
}

export function isFlagged(kind, { score, change } = {}) {
  if (kind === 'added') return change === 'added';
  if (kind === 'fit') return Number.isFinite(score) && score >= bestFitScore;
  return false;
}

export function nodeKey(node) {
  return node.leaf != null ? `p${node.leaf}` : `c${node.id}`;
}

function leafNode(point, index) {
  return {
    x: mercatorX(point.lon),
    y: mercatorY(point.lat),
    lat: point.lat,
    lon: point.lon,
    count: 1,
    flagged: point.flag ? 1 : 0,
    leaf: index,
    south: point.lat,
    north: point.lat,
    west: point.lon,
    east: point.lon,
    parent: null,
    zoom: Infinity
  };
}

function sortedLevel(nodes) {
  const order = nodes.map((node, position) => ({ node, position }));
  order.sort((a, b) => a.node.x - b.node.x || a.node.y - b.node.y || a.position - b.position);
  const sorted = order.map(item => item.node);
  return { nodes: sorted, xs: Float64Array.from(sorted, node => node.x) };
}

// Merges the nodes of zoom z + 1 into the nodes of zoom z. Neighbours are found through a hash
// grid with cells the size of the merge radius, so each node only looks at nine cells.
function clusterLevel(nodes, zoom, radius, nextId) {
  const r = radius;
  const r2 = r * r;
  const span = Math.ceil(1 / r) + 3;
  const grid = new Map();
  const cellKey = (cx, cy) => (cx + 1) * span + (cy + 1);
  for (let i = 0; i < nodes.length; i++) {
    const key = cellKey(Math.floor(nodes[i].x / r), Math.floor(nodes[i].y / r));
    const cell = grid.get(key);
    if (cell) cell.push(i);
    else grid.set(key, [i]);
  }
  const out = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.zoom <= zoom) continue;
    node.zoom = zoom;
    const cx = Math.floor(node.x / r);
    const cy = Math.floor(node.y / r);
    const neighbours = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const cell = grid.get(cellKey(cx + dx, cy + dy));
        if (!cell) continue;
        for (const j of cell) {
          const other = nodes[j];
          if (other.zoom <= zoom) continue;
          const ex = other.x - node.x;
          const ey = other.y - node.y;
          if (ex * ex + ey * ey <= r2) neighbours.push(j);
        }
      }
    }
    if (!neighbours.length) {
      out.push(node);
      continue;
    }
    // Neighbours are taken in index order so the result does not depend on hash iteration order.
    neighbours.sort((a, b) => a - b);
    const children = [node];
    for (const j of neighbours) {
      nodes[j].zoom = zoom;
      children.push(nodes[j]);
    }
    let count = 0;
    let flagged = 0;
    let wx = 0;
    let wy = 0;
    let south = Infinity;
    let north = -Infinity;
    let west = Infinity;
    let east = -Infinity;
    for (const child of children) {
      count += child.count;
      flagged += child.flagged;
      wx += child.x * child.count;
      wy += child.y * child.count;
      south = Math.min(south, child.south);
      north = Math.max(north, child.north);
      west = Math.min(west, child.west);
      east = Math.max(east, child.east);
    }
    const x = wx / count;
    const y = wy / count;
    const cluster = {
      id: nextId(),
      x,
      y,
      lat: unprojectY(y),
      lon: unprojectX(x),
      count,
      flagged,
      formed: zoom,
      children,
      south,
      north,
      west,
      east,
      parent: null,
      zoom: Infinity
    };
    for (const child of children) child.parent = cluster;
    out.push(cluster);
  }
  return out;
}

// points: [{ lat, lon, flag }]; a point's position in the list is its leaf number.
// radius is in screen pixels and extent is the tile size, so the merge distance at zoom z is
// radius / (extent * 2^z) of the world's width.
export function buildClusterIndex(points, { radius = 60, extent = 256, minZoom = 0, maxZoom = 19 } = {}) {
  const leaves = [];
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    if (!Number.isFinite(point?.lat) || !Number.isFinite(point?.lon)) continue;
    leaves[i] = leafNode(point, i);
  }
  let id = 0;
  const nextId = () => id++;
  const levels = [];
  let current = leaves.filter(Boolean);
  levels[maxZoom + 1] = sortedLevel(current);
  for (let zoom = maxZoom; zoom >= minZoom; zoom--) {
    current = clusterLevel(current, zoom, radius / (extent * 2 ** zoom), nextId);
    levels[zoom] = sortedLevel(current);
  }
  return { levels, leaves, minZoom, maxZoom, size: levels[maxZoom + 1].nodes.length };
}

function levelFor(index, zoom) {
  const z = Math.max(index.minZoom, Math.min(index.maxZoom + 1, Math.floor(zoom)));
  return index.levels[z];
}

function lowerBound(xs, value) {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Splits a view's longitudes into ranges inside -180..180, since Leaflet can report a west edge
// below -180 or an east edge above 180 when the view crosses the antimeridian.
export function longitudeRanges(west, east) {
  if (!(east - west < 360)) return [[-180, 180]];
  const start = ((west + 180) % 360 + 360) % 360 - 180;
  const end = start + (east - west);
  return end > 180 ? [[start, 180], [-180, end - 360]] : [[start, end]];
}

// Nodes of one zoom level inside [west, south, east, north].
export function getClusters(index, [west, south, east, north], zoom) {
  const level = levelFor(index, zoom);
  const top = mercatorY(north);
  const bottom = mercatorY(south);
  const out = [];
  for (const [from, to] of longitudeRanges(west, east)) {
    const minX = mercatorX(from);
    const maxX = mercatorX(to);
    for (let i = lowerBound(level.xs, minX); i < level.xs.length && level.xs[i] <= maxX; i++) {
      const node = level.nodes[i];
      if (node.y >= top && node.y <= bottom) out.push(node);
    }
  }
  return out;
}

export function countPoints(nodes) {
  return nodes.reduce((sum, node) => sum + node.count, 0);
}

// The leaf numbers inside a node, in ascending order.
export function clusterLeaves(node) {
  if (node.leaf != null) return [node.leaf];
  const out = [];
  const stack = [node];
  while (stack.length) {
    const current = stack.pop();
    if (current.leaf != null) out.push(current.leaf);
    else stack.push(...current.children);
  }
  return out.sort((a, b) => a - b);
}

// The zoom at which a cluster first splits into its children.
export function expansionZoom(node) {
  return node.leaf != null ? -Infinity : node.formed + 1;
}

// The lowest zoom at which a point is drawn on its own.
export function visibleZoom(index, leaf) {
  const node = index.leaves[leaf];
  if (!node) return Infinity;
  return node.parent ? node.parent.formed + 1 : index.minZoom;
}

// The node that holds a point at a zoom: the point itself, or the cluster it is part of.
export function nodeAt(index, leaf, zoom) {
  let node = index.leaves[leaf];
  if (!node) return null;
  const z = Math.max(index.minZoom, Math.min(index.maxZoom + 1, Math.floor(zoom)));
  while (node.parent && node.parent.formed >= z) node = node.parent;
  return node;
}

function ancestorIn(node, keys) {
  for (let current = node.parent; current; current = current.parent) {
    if (keys.has(nodeKey(current))) return current;
  }
  return null;
}

// What changes on screen between two sets of drawn nodes. A node that appears because its cluster
// split starts from that cluster (`from`); a node that disappears into a bigger cluster moves to it
// (`to`), and that cluster appears as its parts arrive. Anything else simply fades.
export function transitionPlan(previous, next) {
  const before = new Set(previous.map(nodeKey));
  const after = new Set(next.map(nodeKey));
  const enter = next.filter(node => !before.has(nodeKey(node))).map(node => ({ node, from: ancestorIn(node, before) }));
  const leave = previous.filter(node => !after.has(nodeKey(node))).map(node => ({ node, to: ancestorIn(node, after) }));
  return { enter, leave };
}

// Pixel offsets for points fanned out around a cluster that cannot split further: a circle for a
// few, an Archimedean spiral for more, so neighbouring pins never touch.
export function spiderfyPositions(count, { spacing = 24, minRadius = 24, circleMax = 9 } = {}) {
  if (count <= 0) return [];
  if (count === 1) return [{ x: 0, y: -minRadius }];
  if (count <= circleMax) {
    const radius = Math.max(minRadius, spacing * count / (2 * Math.PI));
    return Array.from({ length: count }, (_, i) => {
      const angle = -Math.PI / 2 + i * 2 * Math.PI / count;
      return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
    });
  }
  const out = [];
  let length = minRadius * .6;
  let angle = 0;
  for (let i = 0; i < count; i++) {
    angle += spacing / length + i * .0005;
    out.push({ x: length * Math.cos(angle), y: length * Math.sin(angle) });
    length += 2 * Math.PI * (spacing * .22) / angle;
  }
  return out;
}

// Badge diameter in pixels, growing with the logarithm of the count.
export function badgeSize(count) {
  return Math.min(64, Math.round(30 + 7 * Math.log10(Math.max(2, count))));
}

export function countLabel(count) {
  if (count < 1000) return String(count);
  if (count < 10000) return `${(Math.floor(count / 100) / 10).toString()}k`;
  return `${Math.floor(count / 1000)}k`;
}

// The cubic-bezier(.2, .8, .2, 1) easing that the app's CSS motion uses, for animations driven
// from script.
export function ease(t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const [x1, y1, x2, y2] = [.2, .8, .2, 1];
  const curve = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let lo = 0;
  let hi = 1;
  let s = t;
  for (let i = 0; i < 30; i++) {
    s = (lo + hi) / 2;
    if (curve(x1, x2, s) < t) lo = s;
    else hi = s;
  }
  return curve(y1, y2, s);
}
