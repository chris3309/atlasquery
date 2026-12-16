import { maxQueryResults, metersPerUnit, planConstraints, validatePlan } from './query-plan.js';

// Whole world clue search runs on QLever, a SPARQL engine at the University of Freiburg whose public
// osm-planet index holds all of OpenStreetMap (from osm2rdf). Overpass searches inside a box and can't
// join clues across the planet; QLever can. The public server makes no uptime promise, holds only
// current data (refreshed from the weekly planet file), and has no published limits, so the app
// calls it through its own server, caps results, and keeps map-view search on Overpass.
export const qleverEndpoints = [
  'https://qlever.dev/api/osm-planet',
  'https://qlever.cs.uni-freiburg.de/api/osm-planet'
];
export const worldResultCap = maxQueryResults;

const osmKeyIri = 'https://www.openstreetmap.org/wiki/Key:';
const sparqlPrefixes = [
  'PREFIX osm: <https://www.openstreetmap.org/>',
  'PREFIX geo: <http://www.opengis.net/ont/geosparql#>',
  'PREFIX qlss: <https://qlever.cs.uni-freiburg.de/spatialSearch/>'
];
const sparqlTypeNames = { node: 'n', way: 'w', relation: 'r' };
const sparqlTypeIris = { n: 'osm:node', w: 'osm:way', r: 'osm:relation' };

function sparqlString(value) {
  // Plan validation rules out control characters, so only backslashes and quotes need escaping.
  return '"' + String(value).replace(/[\\"]/g, '\\$&') + '"';
}

function sparqlKey(key) {
  // Keys are limited to [A-Za-z0-9_.:-], which is safe inside an IRI.
  return `<${osmKeyIri}${key}>`;
}

function typeTriples(type, subject, fresh) {
  if (type === 'nwr') return [];
  const types = [...(sparqlTypeNames[type] ?? type)].map(letter => sparqlTypeIris[letter]);
  if (types.length === 1) return [`${subject} a ${types[0]} .`];
  const variable = fresh('type');
  return [`VALUES ${variable} { ${types.join(' ')} }`, `${subject} a ${variable} .`];
}

// One alternative of a target or anchor: its element type and every tag filter, matched as in Overpass QL.
function selectionPattern({ type, filters }, subject, fresh) {
  const positive = [];
  const negative = [];
  for (const { key, op, value, end } of filters) {
    const predicate = sparqlKey(key);
    if (op === 'equals') {
      positive.push(`${subject} ${predicate} ${sparqlString(value)} .`);
    } else if (op === 'exists') {
      positive.push(`${subject} ${predicate} ${fresh('value')} .`);
    } else if (op === 'prefix') {
      const variable = fresh('value');
      positive.push(`${subject} ${predicate} ${variable} .`, `FILTER(STRSTARTS(${variable}, ${sparqlString(value)}))`);
    } else if (op === 'number_range') {
      const variable = fresh('value');
      const numbers = Array.from({ length: Number(end) - Number(value) + 1 }, (_, index) => sparqlString(Number(value) + index));
      positive.push(`VALUES ${variable} { ${numbers.join(' ')} }`, `${subject} ${predicate} ${variable} .`);
    } else if (op === 'not_equals') {
      // Overpass [key!=value] also matches elements without the key.
      negative.push(`FILTER NOT EXISTS { ${subject} ${predicate} ${sparqlString(value)} . }`);
    } else if (op === 'missing') {
      negative.push(`FILTER NOT EXISTS { ${subject} ${predicate} ${fresh('value')} . }`);
    }
  }
  return [...typeTriples(type, subject, fresh), ...positive, ...negative];
}

function selectionsPattern(selections, subject, fresh) {
  const groups = selections.map(selection => selectionPattern(selection, subject, fresh));
  if (groups.length === 1) return groups[0];
  return [groups.map(lines => `{ ${lines.join(' ')} }`).join(' UNION ')];
}

const indent = (lines, depth = 1) => lines.map(line => '  '.repeat(depth) + line);

// Candidates whose geometry lies within radius meters of a clue's anchors. libspatialjoin measures between
// whole geometries, as Overpass "around" does, so a river or railway counts along its full length.
function proximityPattern(targets, { anchors, radius }, index, fresh, measure = true) {
  const geometry = `?geometry${index}`;
  const anchor = `?anchor${index}`;
  const anchorGeometry = `?anchorGeometry${index}`;
  return [
    ...selectionsPattern(targets, '?osm', fresh),
    `?osm geo:hasGeometry/geo:asWKT ${geometry} .`,
    'SERVICE qlss: {',
    ...indent([
      '_:config qlss:algorithm qlss:libspatialjoin ;',
      '  qlss:joinType qlss:within-dist ;',
      `  qlss:maxDistance ${Math.ceil(radius)} ;`,
      `  qlss:left ${geometry} ;`,
      `  qlss:right ${anchorGeometry}${measure ? ' ;' : ' .'}`,
      ...(measure ? [`  qlss:bindDistance ?distance${index} .`] : []),
      `{ ${[...selectionsPattern(anchors, anchor, fresh), `${anchor} geo:hasGeometry/geo:asWKT ${anchorGeometry} .`].join(' ')} }`
    ]),
    '}'
  ];
}

function numberLiteral(number) {
  return String(Number(number.toFixed(6)));
}

// Compiles a clue plan to one SPARQL query for QLever's osm-planet index. Any place or map scope in the
// plan is ignored: the search covers the planet. Near clues become spatial joins grouped to the closest
// anchor, Far clues remove candidates, and results are ordered by clue fit so a capped list keeps the best.
export function compileWorldQuery(plan, cap = worldResultCap) {
  const worldPlan = { ...plan, scope: 'viewport', place: null };
  validatePlan(worldPlan);
  const count = plan.output === 'count';
  const limit = count ? null : Math.min(plan.limit ?? cap, cap);
  let counter = 0;
  const fresh = name => `?${name}${counter++}`;
  const clues = planConstraints(worldPlan).map(({ anchors, distance, unit, mode }) => ({
    anchors, mode, radius: distance * metersPerUnit[unit]
  }));
  const near = clues.map((clue, index) => ({ ...clue, index })).filter(({ mode }) => mode === 'near');
  const far = clues.map((clue, index) => ({ ...clue, index })).filter(({ mode }) => mode === 'far');

  const body = [];
  for (const clue of near) {
    body.push(`{ SELECT ?osm (MIN(?distance${clue.index}) AS ?d${clue.index}) WHERE {`,
      ...indent(proximityPattern(worldPlan.targets, clue, clue.index, fresh), 2), '} GROUP BY ?osm }');
  }
  if (!near.length) body.push(...selectionsPattern(worldPlan.targets, '?osm', fresh));
  for (const clue of far) {
    body.push('MINUS { SELECT DISTINCT ?osm WHERE {', ...indent(proximityPattern(worldPlan.targets, clue, clue.index, fresh, false), 2), '} }');
  }

  const fit = near.length
    ? `((${near.map(({ index, radius }) => `(1 - ?d${index} / ${numberLiteral(radius)})`).join(' + ')}) / ${near.length})`
    : null;
  const lines = [...sparqlPrefixes];
  if (count) {
    lines.push('SELECT (COUNT(DISTINCT ?osm) AS ?count) WHERE {', ...indent(body), '}');
  } else {
    const distances = near.map(({ index }) => `?d${index}`).join(' ');
    lines.push(`SELECT DISTINCT ?osm ?centroid${distances ? ' ' + distances : ''}${fit ? ' ?fit' : ''} WHERE {`, ...indent(body),
      '  OPTIONAL { ?osm geo:hasCentroid/geo:asWKT ?centroid . }');
    if (fit) lines.push(`  BIND(${fit} AS ?fit)`);
    lines.push('}');
    if (fit) lines.push('ORDER BY DESC(?fit)');
    // One extra row shows whether the cap cut the results off.
    lines.push(`LIMIT ${limit + 1}`);
  }
  const query = lines.join('\n');
  if (query.length > 30000) throw new Error('The search is too large. Reduce the number of filters or use a shorter address range.');
  return { query, limit, ranked: Boolean(fit) };
}

// The tags of the returned elements, fetched in a second query once the matches are known.
export function compileTagQuery(keys) {
  const iris = keys.map(key => {
    const [type, id] = key.split('/');
    return `<https://www.openstreetmap.org/${type}/${id}>`;
  });
  return [
    'SELECT ?osm ?key ?value WHERE {',
    `  VALUES ?osm { ${iris.join(' ')} }`,
    '  ?osm ?key ?value .',
    `  FILTER(STRSTARTS(STR(?key), ${sparqlString(osmKeyIri)}))`,
    '}'
  ].join('\n');
}

const elementIri = /^https:\/\/www\.openstreetmap\.org\/(node|way|relation)\/(\d{1,15})$/;
const pointWkt = /^\s*POINT\s*\(\s*(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)\s+(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)\s*\)\s*$/i;

export function readWktPoint(text) {
  const match = pointWkt.exec(String(text ?? ''));
  if (!match) return null;
  const lon = Number(match[1]);
  const lat = Number(match[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// A SPARQL JSON binding maps each variable to an object with a string value.
const isBinding = entry => isPlainObject(entry) &&
  Object.values(entry).every(term => isPlainObject(term) && typeof term.value === 'string');

function bindingsOf(response) {
  const bindings = response?.results?.bindings;
  // A reply that can't be read is QLever's fault, not the search's, so it reports as a gateway error.
  if (!Array.isArray(bindings) || !bindings.every(isBinding)) throw new QleverError('QLever returned an unexpected response.', 502);
  return bindings;
}

// Turns QLever's SPARQL JSON results into Overpass-style elements: nodes with lat and lon, ways and
// relations with a center, so the map, table and exports treat them like any other result.
export function readWorldResults(response, compiled) {
  const bindings = bindingsOf(response);
  if (!compiled.limit) {
    const total = bindings[0]?.count?.value;
    if (!/^\d+$/.test(String(total ?? ''))) throw new QleverError('QLever returned an unreadable count.', 502);
    return { elements: [{ type: 'count', id: 0, tags: { total: String(total) } }], scores: {}, truncated: false };
  }
  const truncated = bindings.length > compiled.limit;
  const seen = new Set();
  const elements = [];
  const scores = {};
  for (const binding of bindings) {
    if (elements.length >= compiled.limit) break;
    const match = elementIri.exec(binding.osm?.value ?? '');
    if (!match) continue;
    const [, type, idText] = match;
    const key = `${type}/${idText}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const id = Number(idText);
    const point = readWktPoint(binding.centroid?.value);
    const item = type === 'node' && point ? { type, id, lat: point.lat, lon: point.lon, tags: {} }
      : point ? { type, id, center: point, tags: {} } : { type, id, tags: {} };
    elements.push(item);
    const fit = Number(binding.fit?.value);
    if (compiled.ranked && Number.isFinite(fit)) scores[key] = Math.max(0, Math.min(100, fit * 100));
  }
  return { elements, scores, truncated };
}

export function applyWorldTags(elements, response) {
  const tags = new Map();
  for (const binding of bindingsOf(response)) {
    const match = elementIri.exec(binding.osm?.value ?? '');
    const key = binding.key?.value ?? '';
    if (!match || !key.startsWith(osmKeyIri) || typeof binding.value?.value !== 'string') continue;
    const id = `${match[1]}/${match[2]}`;
    if (!tags.has(id)) tags.set(id, {});
    tags.get(id)[key.slice(osmKeyIri.length)] = binding.value.value;
  }
  return elements.map(item => tags.has(`${item.type}/${item.id}`) ? { ...item, tags: tags.get(`${item.type}/${item.id}`) } : item);
}

export class QleverError extends Error {
  constructor(message, status = 502, retryable = false) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

const unavailable = 'Map view search still works: switch Search to Map view.';

// Reads one QLever answer, telling a problem with the search apart from a server that is down or busy.
export async function readQleverResponse(response) {
  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    // An error page from a proxy in front of the server.
  }
  if (response.ok && payload?.results) return payload;
  const exception = typeof payload?.exception === 'string' ? payload.exception.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  if (response.status === 429) throw new QleverError(`QLever is limiting requests. Try again in a minute. ${unavailable}`, 503, false);
  if (/time ?out|timed out|cancel/i.test(exception)) {
    throw new QleverError(`QLever stopped the search because it took too long. Add clues or narrow the feature tags. ${unavailable}`, 504, false);
  }
  if (response.status >= 500 || !payload) {
    throw new QleverError(`QLever’s public server is down or busy (HTTP ${response.status}). ${unavailable}`, 502, true);
  }
  throw new QleverError(exception ? `QLever could not run this search: ${exception}` : `QLever returned HTTP ${response.status}.`, 422, false);
}

// Posts a SPARQL query to each QLever address in turn. Both names point at the same Freiburg service, so a
// second address helps only when one name fails to answer at all; a slow search is not sent twice.
export async function requestQlever(query, { fetchImpl = fetch, timeout = 50000, endpoints = qleverEndpoints } = {}) {
  let lastError;
  for (const endpoint of endpoints) {
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { Accept: 'application/sparql-results+json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ query }).toString(),
        signal: AbortSignal.timeout(timeout)
      });
      return await readQleverResponse(response);
    } catch (error) {
      if (error.name === 'TimeoutError') {
        throw new QleverError(`QLever didn’t answer within ${Math.round(timeout / 1000)} seconds. It may be busy or down, or the search is too broad. ${unavailable}`, 504);
      }
      if (error instanceof QleverError && !error.retryable) throw error;
      lastError = error instanceof QleverError ? error : new QleverError(`QLever’s public server could not be reached. ${unavailable}`, 502, true);
    }
  }
  throw lastError;
}

// Runs a whole world clue search: the matches, then their tags. A failed tag lookup keeps the matches.
export async function runWorldSearch(plan, options = {}) {
  const compiled = compileWorldQuery(plan);
  const results = readWorldResults(await requestQlever(compiled.query, options), compiled);
  let tagsMissing = false;
  const keys = results.elements.filter(item => item.type !== 'count').map(item => `${item.type}/${item.id}`);
  if (keys.length) {
    try {
      results.elements = applyWorldTags(results.elements, await requestQlever(compileTagQuery(keys), options));
    } catch {
      tagsMissing = true;
    }
  }
  return { ...results, tagsMissing, limit: compiled.limit };
}
