import { validBounds } from './query-plan.js';

const templates = [
  { words: /\b(cafes?|coffee(?: shops?)?)\b/i, tag: 'amenity=cafe', label: 'Cafés', prompt: 'Find cafés in the current map area.' },
  { words: /\bparks?\b/i, tag: 'leisure=park', label: 'Parks', prompt: 'Show public parks in the current map area.' },
  { words: /\b(cycleways?|bike paths?|bicycle paths?|cycling paths?)\b/i, tag: 'highway=cycleway', type: 'way', label: 'Cycleways', prompt: 'Find mapped cycleways in the current map area.' },
  { words: /\b(railway stations?|train stations?)\b/i, tag: 'railway=station' },
  { words: /\b(bus stops?)\b/i, tag: 'highway=bus_stop' },
  { words: /\b(restaurants?)\b/i, tag: 'amenity=restaurant' },
  { words: /\b(librar(?:y|ies))\b/i, tag: 'amenity=library' },
  { words: /\b(hospitals?)\b/i, tag: 'amenity=hospital' },
  { words: /\b(pharmac(?:y|ies))\b/i, tag: 'amenity=pharmacy' },
  { words: /\b(playgrounds?)\b/i, tag: 'leisure=playground' },
  { words: /\b(museums?)\b/i, tag: 'tourism=museum' },
  { words: /\b(baker(?:y|ies))\b/i, tag: 'shop=bakery' },
  { words: /\b(supermarkets?|grocery stores?)\b/i, tag: 'shop=supermarket' },
  { words: /\b(drinking water|water fountains?)\b/i, tag: 'amenity=drinking_water' },
  { words: /\b(cave entrances?|caves?)\b/i, tag: 'natural=cave_entrance', type: 'node' },
  { words: /\b(public toilets?|restrooms?)\b/i, tag: 'amenity=toilets' }
];

function selector({ tag, type = 'nwr' }) {
  const [key, value] = tag.split('=');
  return `${type}["${key}"="${value}"]({{bbox}});`;
}

function buildTemplate(matches, description) {
  const filters = matches.map(selector);
  const statement = filters.length > 1 ? `(\n  ${filters.join('\n  ')}\n);` : filters[0];
  return `// ${description}\n[out:json][timeout:20];\n\n${statement}\nout geom;`;
}

export const examples = Object.fromEntries(['cafes', 'parks', 'cycleways'].map((key, index) => {
  const template = templates[index];
  return [key, { label: template.label, prompt: template.prompt, query: buildTemplate([template], `${template.label} in the current map area`) }];
}));

// Templates are written without accents, so "café", "CAFÉ" and a decomposed é all read as "cafe".
function foldAccents(text) {
  return String(text ?? '').normalize('NFD').replace(/\p{M}+/gu, '').normalize('NFC');
}

export function templateQuery(input) {
  const prompt = foldAccents(input);
  const matches = templates.filter(template => template.words.test(prompt));
  const features = prompt.replace(/[.!?]+$/, '').replace(/^(find|show(?: me)?|map|display|look for|where are)\s+/i, '').replace(/^all\s+/i, '')
    .replace(/\s+(?:nearby|near here|on (?:this|the) map|in (?:this|the) (?:current )?(?:map(?: area| view)?|viewport|area))$/i, '')
    .split(/\s*,\s*(?:and\s+)?|\s+and\s+/i);
  const supported = features.every(feature => templates.some(({ words }) => {
    const match = feature.match(words);
    return match && match[0].length === feature.length;
  }));
  if (!matches.length || !supported) return null;
  return buildTemplate(matches, 'Matching features in the current map area');
}

// area, when given, limits the search to an outline such as a travel-time area (see reach.js): each ({{bbox}})
// filter becomes area.filter, a poly: filter, and a [bbox:{{bbox}}] setting takes the outline's box, since
// settings can't hold a polygon. usesArea says whether a ({{bbox}}) filter was replaced by the outline.
export function prepareOverpassRequest(source, viewportBounds, { area = null } = {}) {
  if (!source.trim()) throw new Error('Enter an Overpass query first.');
  if (source.length > 30000) throw new Error('Queries must be 30,000 characters or fewer.');

  const trimmed = source.trim();
  let usesViewport = false;
  let usesArea = false;
  const tokens = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|\{\{[\s\S]*?\}\}|\{\{/g;
  const expanded = trimmed.replace(tokens, (token, offset) => {
    if (!token.startsWith('{{')) return token;
    if (!/^\{\{\s*bbox\s*\}\}$/i.test(token)) {
      throw new Error('This workspace supports {{bbox}}. Replace other Turbo shortcuts before running this query.');
    }
    const left = trimmed.slice(0, offset);
    const right = trimmed.slice(offset + token.length);
    const isFilter = /\(\s*$/.test(left) && /^\s*\)/.test(right);
    const isSetting = /\[\s*bbox\s*:\s*$/i.test(left) && /^\s*\]/.test(right);
    if (!isFilter && !isSetting) throw new Error('Put {{bbox}} in a bounding-box filter or setting.');
    const bounds = area ? area.bounds : viewportBounds;
    if (!validBounds(bounds)) throw new Error('Choose valid map bounds before running this query.');
    usesViewport = true;
    if (area && isFilter) {
      usesArea = true;
      return area.filter;
    }
    return bounds.map(value => value.toFixed(6)).join(',');
  });
  if (expanded.length > 30000) throw new Error('Queries must be 30,000 characters or fewer after expanding map bounds.');

  const leading = expanded.match(/^(?:\s+|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/)[0];
  const body = expanded.slice(leading.length);
  if (!body) throw new Error('Enter an Overpass query first.');
  if (body.startsWith('<')) throw new Error('Use Overpass QL in the query editor.');
  const settings = body.match(/^(?:\s*\[(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\]"'])*\])+/)?.[0] || '';
  const format = settings.match(/\[\s*out\s*:\s*([^\]]+)\]/i)?.[1].trim();
  if (format && format !== 'json') throw new Error('Use [out:json] so results can be read and mapped.');
  const query = format ? expanded : leading + '[out:json]' + (settings ? '' : ';') + body;
  return { query, usesViewport, usesArea };
}

// Retain the QL-only interface for code that needs the submitted query text.
export function prepareOverpassQuery(source, viewportBounds) {
  return prepareOverpassRequest(source, viewportBounds).query;
}
