// Reads GeoJSON, KML and GPX files into GeoJSON features for the Overlay files tool (overlay-tool.js draws
// them). Everything here is pure, so it runs in Node tests: KML and GPX go through the small XML reader below
// rather than the browser's DOMParser. Nothing is sent anywhere; the file is read in the browser.

export const overlayLimits = { bytes: 25 * 1024 * 1024, features: 20000, vertices: 500000 };

export class OverlayFileError extends Error {}

const fail = message => { throw new OverlayFileError(message); };

// The kind of file, from its name and then its first characters: 'geojson', 'kml', 'gpx', 'kmz' or null.
export function overlayKind(name = '', text = '') {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  if (extension === 'kmz') return 'kmz';
  if (['geojson', 'json'].includes(extension)) return 'geojson';
  if (extension === 'kml') return 'kml';
  if (extension === 'gpx') return 'gpx';
  const start = String(text).slice(0, 2000).replace(/^\uFEFF/, '').trimStart();
  if (start.startsWith('{')) return 'geojson';
  if (/<kml[\s>]/i.test(start)) return 'kml';
  if (/<gpx[\s>]/i.test(start)) return 'gpx';
  return null;
}

// Whether a file looks like one the tool reads, by name or type, for drag and drop.
export function isOverlayFile(file) {
  if (!file) return false;
  return /\.(geojson|json|kml|kmz|gpx)$/i.test(file.name ?? '') ||
    ['application/geo+json', 'application/vnd.google-earth.kml+xml', 'application/gpx+xml'].includes(file.type);
}

// --- A small XML reader --------------------------------------------------------------------------------
// Enough XML for KML and GPX: elements, attributes, text, CDATA and character references. Comments,
// processing instructions and the DOCTYPE are skipped. Names keep their prefix off (gx:Track is Track).

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(text) {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, ref) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return entities[ref.toLowerCase()] ?? whole;
  });
}

const localName = name => name.slice(name.indexOf(':') + 1);

export function parseXml(source) {
  const text = String(source);
  const root = { name: '#document', attributes: {}, children: [], text: '' };
  const stack = [root];
  let index = 0;
  const top = () => stack[stack.length - 1];
  const addText = value => { if (value) top().text += value; };
  while (index < text.length) {
    const open = text.indexOf('<', index);
    if (open < 0) {
      addText(decode(text.slice(index)));
      break;
    }
    addText(decode(text.slice(index, open)));
    if (text.startsWith('<!--', open)) {
      const end = text.indexOf('-->', open + 4);
      if (end < 0) fail('The file ends inside a comment.');
      index = end + 3;
    } else if (text.startsWith('<![CDATA[', open)) {
      const end = text.indexOf(']]>', open + 9);
      if (end < 0) fail('The file ends inside a CDATA section.');
      addText(text.slice(open + 9, end));
      index = end + 3;
    } else if (text.startsWith('<?', open)) {
      const end = text.indexOf('?>', open + 2);
      if (end < 0) fail('The file ends inside a processing instruction.');
      index = end + 2;
    } else if (text.startsWith('<!', open)) {
      // A DOCTYPE, possibly with an internal subset in brackets.
      let depth = 0;
      let at = open + 2;
      for (; at < text.length; at += 1) {
        if (text[at] === '[') depth += 1;
        else if (text[at] === ']') depth -= 1;
        else if (text[at] === '>' && depth <= 0) break;
      }
      index = at + 1;
    } else if (text[open + 1] === '/') {
      const end = text.indexOf('>', open);
      if (end < 0) fail('The file ends inside a closing tag.');
      const name = localName(text.slice(open + 2, end).trim());
      if (stack.length < 2 || top().name !== name) fail(`The file's XML is not well formed near </${name}>.`);
      stack.pop();
      index = end + 1;
    } else {
      // A start tag. Quoted attribute values may hold '>', so the end is found outside quotes.
      let at = open + 1;
      let quote = null;
      for (; at < text.length; at += 1) {
        const char = text[at];
        if (quote) { if (char === quote) quote = null; }
        else if (char === '"' || char === "'") quote = char;
        else if (char === '>') break;
      }
      if (at >= text.length) fail('The file ends inside a tag.');
      let body = text.slice(open + 1, at);
      const selfClosing = body.endsWith('/');
      if (selfClosing) body = body.slice(0, -1);
      const nameMatch = /^[^\s/>]+/.exec(body);
      if (!nameMatch) fail('The file has a tag with no name.');
      const node = { name: localName(nameMatch[0]), attributes: {}, children: [], text: '' };
      for (const [, key, , value] of body.slice(nameMatch[0].length).matchAll(/([^\s=]+)\s*=\s*(["'])([\s\S]*?)\2/g)) {
        node.attributes[localName(key)] = decode(value);
      }
      top().children.push(node);
      if (!selfClosing) stack.push(node);
      index = at + 1;
    }
  }
  if (stack.length > 1) fail(`The file's XML is not well formed: <${top().name}> is never closed.`);
  return root;
}

const child = (node, name) => node?.children.find(item => item.name === name) ?? null;
const childText = (node, name) => child(node, name)?.text.trim() ?? '';
function* descendants(node, name) {
  for (const item of node.children) {
    if (item.name === name) yield item;
    else yield* descendants(item, name);
  }
}

// --- Geometry checks -------------------------------------------------------------------------------------

const validPosition = position => Array.isArray(position) && position.length >= 2 &&
  Number.isFinite(position[0]) && Number.isFinite(position[1]) && Math.abs(position[0]) <= 180 && Math.abs(position[1]) <= 90;

// Positions as [lon, lat], dropping any altitude so every position has the same shape.
const position2d = position => [position[0], position[1]];

function cleanLine(positions) {
  const line = (positions ?? []).filter(validPosition).map(position2d);
  return line.length >= 2 ? line : null;
}

function cleanRing(positions) {
  const ring = cleanLine(positions);
  if (!ring || ring.length < 3) return null;
  const [first, last] = [ring[0], ring[ring.length - 1]];
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first]);
  return ring.length >= 4 ? ring : null;
}

function cleanPolygon(rings) {
  const [outer, ...holes] = rings ?? [];
  const shell = cleanRing(outer);
  return shell ? [shell, ...holes.map(cleanRing).filter(Boolean)] : null;
}

// A GeoJSON geometry with bad positions removed, or null when nothing drawable is left.
export function cleanGeometry(geometry) {
  if (!geometry || typeof geometry !== 'object') return null;
  const { type, coordinates } = geometry;
  if (type === 'Point') return validPosition(coordinates) ? { type, coordinates: position2d(coordinates) } : null;
  if (type === 'MultiPoint') {
    const points = (coordinates ?? []).filter(validPosition).map(position2d);
    return points.length ? { type, coordinates: points } : null;
  }
  if (type === 'LineString') {
    const line = cleanLine(coordinates);
    return line ? { type, coordinates: line } : null;
  }
  if (type === 'MultiLineString') {
    const lines = (coordinates ?? []).map(cleanLine).filter(Boolean);
    return lines.length ? { type, coordinates: lines } : null;
  }
  if (type === 'Polygon') {
    const polygon = cleanPolygon(coordinates);
    return polygon ? { type, coordinates: polygon } : null;
  }
  if (type === 'MultiPolygon') {
    const polygons = (coordinates ?? []).map(cleanPolygon).filter(Boolean);
    return polygons.length ? { type, coordinates: polygons } : null;
  }
  if (type === 'GeometryCollection') {
    const geometries = (geometry.geometries ?? []).map(cleanGeometry).filter(Boolean);
    return geometries.length ? { type, geometries } : null;
  }
  return null;
}

// How many positions a geometry holds.
export function vertexCount(geometry) {
  if (!geometry) return 0;
  if (geometry.type === 'GeometryCollection') return geometry.geometries.reduce((sum, item) => sum + vertexCount(item), 0);
  const count = value => Array.isArray(value[0]) ? value.reduce((sum, item) => sum + count(item), 0) : 1;
  return count(geometry.coordinates);
}

// 'point', 'line' or 'area' for counting, by the first drawable part of the geometry.
export function geometryKind(geometry) {
  const type = geometry?.type === 'GeometryCollection' ? geometry.geometries[0]?.type : geometry?.type;
  if (/Point/.test(type ?? '')) return 'point';
  if (/LineString/.test(type ?? '')) return 'line';
  if (/Polygon/.test(type ?? '')) return 'area';
  return null;
}

// --- GeoJSON ----------------------------------------------------------------------------------------------

function geoJsonFeatures(text) {
  let data;
  try {
    data = JSON.parse(String(text).replace(/^\uFEFF/, ''));
  } catch {
    fail('The file is not valid JSON.');
  }
  if (!data || typeof data !== 'object') fail('The file is not GeoJSON.');
  if (data.type === 'FeatureCollection') {
    if (!Array.isArray(data.features)) fail('The FeatureCollection has no features list.');
    return data.features;
  }
  if (data.type === 'Feature') return [data];
  if (typeof data.type === 'string' && ('coordinates' in data || 'geometries' in data)) return [{ type: 'Feature', properties: {}, geometry: data }];
  fail('The file is not GeoJSON: it needs a FeatureCollection, a Feature or a geometry.');
}

// --- KML --------------------------------------------------------------------------------------------------

// KML coordinates: "lon,lat[,alt]" tuples separated by whitespace.
const kmlPositions = text => String(text ?? '').trim().split(/\s+/).filter(Boolean)
  .map(tuple => tuple.split(',').map(Number));

function kmlGeometries(node) {
  const out = [];
  for (const item of node.children) {
    if (item.name === 'Point') out.push({ type: 'Point', coordinates: kmlPositions(childText(item, 'coordinates'))[0] });
    else if (item.name === 'LineString') out.push({ type: 'LineString', coordinates: kmlPositions(childText(item, 'coordinates')) });
    else if (item.name === 'LinearRing') out.push({ type: 'Polygon', coordinates: [kmlPositions(childText(item, 'coordinates'))] });
    else if (item.name === 'Polygon') {
      const ring = boundary => kmlPositions(childText(child(boundary, 'LinearRing'), 'coordinates'));
      const outer = child(item, 'outerBoundaryIs');
      const holes = item.children.filter(part => part.name === 'innerBoundaryIs');
      out.push({ type: 'Polygon', coordinates: [ring(outer), ...holes.map(ring)] });
    } else if (item.name === 'Track') {
      // gx:Track keeps its positions as "lon lat alt" in gx:coord elements.
      const positions = item.children.filter(part => part.name === 'coord').map(part => part.text.trim().split(/\s+/).map(Number));
      out.push({ type: 'LineString', coordinates: positions });
    } else if (item.name === 'MultiGeometry' || item.name === 'MultiTrack') out.push(...kmlGeometries(item));
  }
  return out;
}

// A description's HTML as plain text, since the popup shows text only.
export function plainText(html) {
  return decode(String(html ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr)>/gi, '\n').replace(/<[^>]*>/g, ''))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

function kmlFeatures(text) {
  const root = parseXml(text);
  const features = [];
  for (const placemark of descendants(root, 'Placemark')) {
    const properties = {};
    const name = childText(placemark, 'name');
    const description = plainText(child(placemark, 'description')?.text);
    if (name) properties.name = name;
    if (description) properties.description = description;
    for (const data of descendants(placemark, 'Data')) {
      const key = data.attributes.name;
      if (key && !(key in properties)) properties[key] = childText(data, 'value');
    }
    for (const data of descendants(placemark, 'SimpleData')) {
      const key = data.attributes.name;
      if (key && !(key in properties)) properties[key] = data.text.trim();
    }
    const geometries = kmlGeometries(placemark);
    const geometry = geometries.length === 1 ? geometries[0] : { type: 'GeometryCollection', geometries };
    features.push({ type: 'Feature', properties, geometry });
  }
  return features;
}

// --- GPX --------------------------------------------------------------------------------------------------

const gpxPosition = point => [Number(point.attributes.lon), Number(point.attributes.lat)];

function gpxProperties(node, kind) {
  const properties = { gpx: kind };
  for (const key of ['name', 'desc', 'cmt', 'type', 'time', 'ele']) {
    const value = childText(node, key);
    if (value) properties[key === 'desc' ? 'description' : key] = value;
  }
  return properties;
}

function gpxFeatures(text) {
  const root = parseXml(text);
  const gpx = child(root, 'gpx') ?? fail('The file is not GPX: it has no <gpx> element.');
  const features = [];
  for (const node of gpx.children) {
    if (node.name === 'wpt') {
      features.push({ type: 'Feature', properties: gpxProperties(node, 'waypoint'), geometry: { type: 'Point', coordinates: gpxPosition(node) } });
    } else if (node.name === 'rte') {
      const line = node.children.filter(part => part.name === 'rtept').map(gpxPosition);
      features.push({ type: 'Feature', properties: gpxProperties(node, 'route'), geometry: { type: 'LineString', coordinates: line } });
    } else if (node.name === 'trk') {
      const segments = node.children.filter(part => part.name === 'trkseg')
        .map(segment => segment.children.filter(part => part.name === 'trkpt').map(gpxPosition));
      features.push({ type: 'Feature', properties: gpxProperties(node, 'track'), geometry: { type: 'MultiLineString', coordinates: segments } });
    }
  }
  return features;
}

// --- The whole file ---------------------------------------------------------------------------------------

// Properties keep only text, numbers and booleans, so the popup never renders markup or nested objects.
function cleanProperties(properties) {
  const out = {};
  if (!properties || typeof properties !== 'object') return out;
  for (const [key, value] of Object.entries(properties)) {
    if (value == null) continue;
    if (['string', 'number', 'boolean'].includes(typeof value)) out[key] = value;
    else out[key] = JSON.stringify(value);
  }
  return out;
}

// Reads a file's text into { kind, features, counts: { point, line, area }, skipped, truncated }. Features
// with nothing drawable are skipped and counted; past the limits the rest are left out and `truncated` says
// so. Throws OverlayFileError with a message for the person when the file can't be read at all.
export function parseOverlayFile(name, text) {
  const kind = overlayKind(name, text);
  if (kind === 'kmz') fail('KMZ is a zipped KML. Unzip it and open the doc.kml inside, or export KML from Google Earth or My Maps.');
  if (!kind) fail('Open a GeoJSON, KML or GPX file.');
  if (String(text).length > overlayLimits.bytes) fail('The file is larger than 25 MB.');
  const raw = kind === 'geojson' ? geoJsonFeatures(text) : kind === 'kml' ? kmlFeatures(text) : gpxFeatures(text);
  const features = [];
  const counts = { point: 0, line: 0, area: 0 };
  let skipped = 0;
  let vertices = 0;
  let truncated = false;
  for (const item of raw) {
    const geometry = cleanGeometry(item?.geometry);
    if (!geometry) {
      skipped += 1;
      continue;
    }
    const size = vertexCount(geometry);
    if (features.length >= overlayLimits.features || vertices + size > overlayLimits.vertices) {
      truncated = true;
      break;
    }
    vertices += size;
    counts[geometryKind(geometry)] += 1;
    features.push({ type: 'Feature', properties: cleanProperties(item.properties), geometry });
  }
  if (!features.length) fail(skipped ? 'Nothing in the file could be drawn: its features have no valid coordinates.' : 'The file has no features to draw.');
  return { kind, features, counts, skipped, truncated };
}

// A feature's label for its popup: its name or title property, or what kind of shape it is.
export function featureLabel(properties = {}, geometry) {
  for (const key of ['name', 'Name', 'NAME', 'title', 'label']) {
    const value = properties[key];
    if (value != null && String(value).trim()) return String(value).trim();
  }
  return { point: 'Point', line: 'Line', area: 'Area' }[geometryKind(geometry)] ?? 'Feature';
}

// One line on what a file holds, for its row in the panel: "3 points, 1 line, 2 areas".
export function countsText(counts) {
  const parts = [['point', 'points'], ['line', 'lines'], ['area', 'areas']]
    .filter(([key]) => counts?.[key])
    .map(([key, plural]) => `${counts[key].toLocaleString('en-US')} ${counts[key] === 1 ? key : plural}`);
  return parts.join(', ') || 'Nothing to draw';
}
