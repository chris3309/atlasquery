import { isOsmRecord, osmUrl } from './csv-export.js';

// KML (Google Earth) and GPX 1.1 (GPS apps) downloads of the results. Both take the same
// GeoJSON features the GeoJSON export saves and list them in the CSV's order: result records
// in table order, leaving out records that are not OSM elements or have no map geometry.

const attribution = '© OpenStreetMap contributors';
const copyrightUrl = 'https://www.openstreetmap.org/copyright';
const fallbackTitle = 'Atlas Query results';

// XML 1.0 forbids most control characters, unpaired surrogates and U+FFFE/U+FFFF, and OSM tag
// values can hold any of them, so they are removed rather than escaped.
const invalidXml = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function cleanText(value) {
  return value == null ? '' : String(value).replace(invalidXml, '');
}

// Escapes text for XML element content and double-quoted attributes.
export function xmlText(value) {
  return cleanText(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

// Google Earth reads a KML description as HTML once the XML is parsed, so tag values are
// HTML-escaped first and the whole description is XML-escaped again. A value such as
// <script> then shows as text instead of becoming markup.
const htmlText = xmlText;

// Degrees with up to 7 decimals (about 1 cm), never in exponent form.
export function formatDegrees(value) {
  const text = value.toFixed(7).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return text === '-0' ? '0' : text;
}

const validPosition = position => Array.isArray(position) && Number.isFinite(position[0]) && Number.isFinite(position[1]);

// Pairs each exportable record with its feature, in the records' order.
export function orderedFeatures(items, features) {
  const byKey = new Map(features.filter(feature => feature?.geometry).map(feature => [String(feature.id), feature]));
  const pairs = [];
  for (const item of items) {
    if (!isOsmRecord(item)) continue;
    const feature = byKey.get(`${item.type}/${item.id}`);
    if (feature) pairs.push({ item, feature });
  }
  return pairs;
}

function details(item, { tag, scores = new Map(), changes = new Map(), changeLabels = {} }) {
  const key = `${item.type}/${item.id}`;
  const score = scores.get(key);
  const change = changes.get(key);
  const mainTag = tag ? tag(item) : '';
  return {
    clueFit: score == null ? null : Math.round(score),
    change: change ? changeLabels[change] ?? change : '',
    mainTag: mainTag === '—' ? '' : mainTag,
    url: osmUrl(item),
    tags: Object.entries(item.tags ?? {})
  };
}

// KML

const kmlPosition = position => `${formatDegrees(position[0])},${formatDegrees(position[1])}`;
const kmlPositions = positions => positions.filter(validPosition).map(kmlPosition).join(' ');
const kmlRing = ring => `<LinearRing><coordinates>${kmlPositions(ring)}</coordinates></LinearRing>`;

function kmlPolygon(rings) {
  const [outer, ...holes] = rings;
  if (!outer?.length) return '';
  return `<Polygon><outerBoundaryIs>${kmlRing(outer)}</outerBoundaryIs>${holes.map(hole => `<innerBoundaryIs>${kmlRing(hole)}</innerBoundaryIs>`).join('')}</Polygon>`;
}

const multi = parts => {
  const kept = parts.filter(Boolean);
  return kept.length > 1 ? `<MultiGeometry>${kept.join('')}</MultiGeometry>` : kept[0] ?? '';
};

// GeoJSON positions are [lon, lat], which is also KML's order.
export function kmlGeometry(geometry) {
  const { type, coordinates: c } = geometry ?? {};
  switch (type) {
    case 'Point': return validPosition(c) ? `<Point><coordinates>${kmlPosition(c)}</coordinates></Point>` : '';
    case 'LineString': return c?.length ? `<LineString><tessellate>1</tessellate><coordinates>${kmlPositions(c)}</coordinates></LineString>` : '';
    case 'Polygon': return kmlPolygon(c ?? []);
    case 'MultiPoint': return multi((c ?? []).map(point => kmlGeometry({ type: 'Point', coordinates: point })));
    case 'MultiLineString': return multi((c ?? []).map(line => kmlGeometry({ type: 'LineString', coordinates: line })));
    case 'MultiPolygon': return multi((c ?? []).map(kmlPolygon));
    case 'GeometryCollection': return multi((geometry.geometries ?? []).map(kmlGeometry));
    default: return '';
  }
}

function kmlDescription(info) {
  const lines = [];
  if (info.clueFit != null) lines.push(`Clue fit: ${info.clueFit}%`);
  if (info.change) lines.push(`Change: ${htmlText(info.change)}`);
  for (const [key, value] of info.tags) lines.push(`${htmlText(key)} = ${htmlText(value)}`);
  if (info.url) lines.push(`<a href="${htmlText(info.url)}">View on OpenStreetMap</a>`);
  return xmlText(lines.join('<br>'));
}

const kmlData = (name, value) => `<Data name="${xmlText(name)}"><value>${xmlText(value)}</value></Data>`;

// Builds a KML document with one Folder named after the query and one Placemark per result.
export function resultsToKml(items, features, { title, label = '', name, ...options }) {
  const placemarks = [];
  for (const { item, feature } of orderedFeatures(items, features)) {
    const geometry = kmlGeometry(feature.geometry);
    if (!geometry) continue;
    const info = details(item, options);
    const data = [kmlData('osm_type', item.type), kmlData('osm_id', item.id)];
    if (info.mainTag) data.push(kmlData('main_tag', info.mainTag));
    if (info.change) data.push(kmlData('change', info.change));
    if (info.clueFit != null) data.push(kmlData('clue_fit', info.clueFit));
    if (info.url) data.push(kmlData('osm_url', info.url));
    placemarks.push(`<Placemark><name>${xmlText(name(item))}</name><description>${kmlDescription(info)}</description><ExtendedData>${data.join('')}</ExtendedData>${geometry}</Placemark>`);
  }
  const folderName = cleanText(title).trim() || fallbackTitle;
  const about = [cleanText(label).trim(), `${attribution}, ${copyrightUrl}`].filter(Boolean).join(' · ');
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    '<Document>',
    `<name>${xmlText(fallbackTitle)}</name>`,
    '<Folder>',
    `<name>${xmlText(folderName)}</name>`,
    `<description>${xmlText(about)}</description>`,
    ...placemarks,
    '</Folder>',
    '</Document>',
    '</kml>',
    ''
  ].join('\n');
  return { xml, count: placemarks.length };
}

// GPX

function ringCentroid(ring) {
  const points = ring.filter(validPosition);
  if (points.length < 3) return null;
  // Measured from the first vertex, which keeps the sums small and precise.
  const [x0, y0] = points[0];
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = [points[i][0] - x0, points[i][1] - y0];
    const next = points[(i + 1) % points.length];
    const [x2, y2] = [next[0] - x0, next[1] - y0];
    const cross = x1 * y2 - x2 * y1;
    area += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  if (area === 0) return null;
  return { area: Math.abs(area / 2), x: x0 + cx / (3 * area), y: y0 + cy / (3 * area) };
}

// Area-weighted centroid of polygons, with holes subtracted.
function polygonsCentroid(polygons) {
  let area = 0;
  let x = 0;
  let y = 0;
  for (const rings of polygons) {
    rings.forEach((ring, index) => {
      const part = ringCentroid(ring ?? []);
      if (!part) return;
      const sign = index === 0 ? 1 : -1;
      area += sign * part.area;
      x += sign * part.area * part.x;
      y += sign * part.area * part.y;
    });
  }
  if (area > 0) return [x / area, y / area];
  return boundsCenter(polygons.flatMap(rings => rings?.[0] ?? []));
}

function boundsCenter(positions) {
  const points = positions.filter(validPosition);
  if (!points.length) return null;
  const xs = points.map(point => point[0]);
  const ys = points.map(point => point[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

// Length of a line in degrees, with longitude shrunk by the cosine of latitude so that
// east-west and north-south steps count about the same on the ground.
function segmentLength(a, b) {
  const scale = Math.cos(((a[1] + b[1]) / 2) * Math.PI / 180);
  return Math.hypot((b[0] - a[0]) * scale, b[1] - a[1]);
}

function lineLength(line) {
  let length = 0;
  for (let i = 1; i < line.length; i++) length += segmentLength(line[i - 1], line[i]);
  return length;
}

// The point halfway along a line, which unlike its centroid always lies on the line.
function lineMidpoint(positions) {
  const line = positions.filter(validPosition);
  if (!line.length) return null;
  let remaining = lineLength(line) / 2;
  for (let i = 1; i < line.length; i++) {
    const step = segmentLength(line[i - 1], line[i]);
    if (step > 0 && remaining <= step) {
      const t = remaining / step;
      return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t];
    }
    remaining -= step;
  }
  return [...line[0]];
}

// One [lon, lat] waypoint for a geometry: the point itself, the middle of a line along its
// length (the longest part of a multi-line), or the area-weighted centroid of an area.
export function representativePoint(geometry) {
  const { type, coordinates: c } = geometry ?? {};
  switch (type) {
    case 'Point': return validPosition(c) ? [c[0], c[1]] : null;
    case 'MultiPoint': {
      const points = (c ?? []).filter(validPosition);
      return points.length ? [points.reduce((sum, p) => sum + p[0], 0) / points.length, points.reduce((sum, p) => sum + p[1], 0) / points.length] : null;
    }
    case 'LineString': return lineMidpoint(c ?? []);
    case 'MultiLineString': {
      const lines = (c ?? []).map(line => (line ?? []).filter(validPosition)).filter(line => line.length);
      if (!lines.length) return null;
      return lineMidpoint(lines.reduce((longest, line) => lineLength(line) > lineLength(longest) ? line : longest));
    }
    case 'Polygon': return polygonsCentroid([c ?? []]);
    case 'MultiPolygon': return polygonsCentroid(c ?? []);
    case 'GeometryCollection': {
      for (const part of geometry.geometries ?? []) {
        const point = representativePoint(part);
        if (point) return point;
      }
      return null;
    }
    default: return null;
  }
}

function gpxDescription(info) {
  const lines = [];
  if (info.clueFit != null) lines.push(`Clue fit: ${info.clueFit}%`);
  if (info.change) lines.push(`Change: ${info.change}`);
  for (const [key, value] of info.tags) lines.push(`${key}=${value}`);
  return xmlText(lines.join('\n'));
}

// Builds a GPX 1.1 file with one waypoint per result. Lines and areas become a single
// waypoint rather than a track, so every result is a named place a GPS app can list and
// navigate to; KML and GeoJSON keep the full shapes.
export function resultsToGpx(items, features, { title, label = '', name, time, ...options }) {
  const waypoints = [];
  for (const { item, feature } of orderedFeatures(items, features)) {
    const point = representativePoint(feature.geometry);
    if (!point || Math.abs(point[1]) > 90 || Math.abs(point[0]) > 180) continue;
    const info = details(item, options);
    const parts = [`<name>${xmlText(name(item))}</name>`, `<desc>${gpxDescription(info)}</desc>`];
    if (info.url) parts.push(`<link href="${xmlText(info.url)}"><text>OpenStreetMap ${xmlText(item.type)} ${xmlText(item.id)}</text></link>`);
    if (info.mainTag) parts.push(`<type>${xmlText(info.mainTag)}</type>`);
    waypoints.push(`<wpt lat="${formatDegrees(point[1])}" lon="${formatDegrees(point[0])}">${parts.join('')}</wpt>`);
  }
  const metadata = [`<name>${xmlText(cleanText(title).trim() || fallbackTitle)}</name>`];
  if (cleanText(label).trim()) metadata.push(`<desc>${xmlText(cleanText(label).trim())}</desc>`);
  metadata.push(
    '<copyright author="OpenStreetMap contributors"><license>https://opendatacommons.org/licenses/odbl/</license></copyright>',
    `<link href="${copyrightUrl}"><text>${xmlText(attribution)}</text></link>`
  );
  if (time) metadata.push(`<time>${xmlText(new Date(time).toISOString())}</time>`);
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Atlas Query" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">',
    `<metadata>${metadata.join('')}</metadata>`,
    ...waypoints,
    '</gpx>',
    ''
  ].join('\n');
  return { xml, count: waypoints.length };
}
