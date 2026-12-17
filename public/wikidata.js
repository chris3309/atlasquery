// Wikidata facts for a result popup: request URLs for the keyless wbgetentities API, and pure parsing of its
// JSON into the few facts a popup shows. Everything returned here is plain text or a built URL; the popup puts
// the text on the page with textContent.

const api = 'https://www.wikidata.org/w/api.php';
const idPattern = /^Q[1-9]\d{0,11}$/;
const julian = 'http://www.wikidata.org/entity/Q1985786';
const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const maxHeritage = 5;

// The first strictly valid Q-id in an OSM wikidata tag. Tags sometimes hold `Q1;Q2` lists; anything that
// isn't a plain Q-id (lowercase, spaces inside, URLs, property or lexeme ids) is ignored.
export function wikidataId(tag) {
  if (typeof tag !== 'string') return null;
  for (const part of tag.split(';')) {
    const id = part.trim();
    if (idPattern.test(id)) return id;
  }
  return null;
}

export function wikidataPage(id) {
  return `https://www.wikidata.org/wiki/${id}`;
}

// languagefallback lets an item with only a language-neutral `mul` label answer under labels.en (with
// language "mul"), which is how many items now carry their name.
function apiUrl(params) {
  const search = new URLSearchParams({ action: 'wbgetentities', format: 'json', origin: '*', languages: 'en', languagefallback: '1', ...params });
  return `${api}?${search}`;
}

export function entityRequestUrl(id) {
  return apiUrl({ ids: id, props: 'labels|descriptions|claims' });
}

// One batched request for the English labels of referenced items (the API takes up to 50 ids).
export function labelsRequestUrl(ids) {
  const valid = [...new Set(ids.filter(id => idPattern.test(id)))].slice(0, 50);
  return valid.length ? apiUrl({ ids: valid.join('|'), props: 'labels' }) : null;
}

// The entity for `id`, following a redirect, where the API answers under the target id.
export function pickEntity(json, id) {
  const entities = json && typeof json === 'object' && json.entities && typeof json.entities === 'object' ? json.entities : null;
  if (!entities) return null;
  if (entities[id] && typeof entities[id] === 'object') return entities[id];
  const others = Object.values(entities).filter(entity => entity && typeof entity === 'object');
  return others.length === 1 ? others[0] : null;
}

function english(map) {
  const value = map?.en?.value;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

// Statements worth showing, preferred rank first, then normal; deprecated ones are dropped.
export function rankedStatements(claims, property) {
  const list = Array.isArray(claims?.[property]) ? claims[property] : [];
  const usable = list.filter(statement => statement && typeof statement === 'object' && statement.rank !== 'deprecated');
  return [...usable.filter(statement => statement.rank === 'preferred'), ...usable.filter(statement => statement.rank !== 'preferred')];
}

// The value of a statement's main snak, or null for "no value", "unknown value" and malformed snaks.
export function snakValue(statement) {
  const snak = statement?.mainsnak;
  if (!snak || snak.snaktype !== 'value') return null;
  return snak.datavalue?.value ?? null;
}

function values(claims, property) {
  return rankedStatements(claims, property).map(statement => ({ statement, value: snakValue(statement) })).filter(item => item.value != null);
}

function ordinal(number) {
  const tens = number % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][number % 10] || 'th';
  return `${number}${suffix}`;
}

// Wikidata time values, such as `+1965-10-28T00:00:00Z` or `-0044-03-15T00:00:00Z`, formatted to their
// precision: 11 day, 10 month, 9 year, 8 decade, 7 century, 6 millennium. Negative years are BCE in
// historical numbering (-0001 is 1 BCE). Month or day `00` falls back to the coarser precision. Dates on the
// Julian calendar say so. Returns null for anything it can't read.
export function formatWikidataTime(value) {
  const match = typeof value?.time === 'string' ? /^([+-])(\d{1,16})-(\d{2})-(\d{2})T/.exec(value.time) : null;
  if (!match) return null;
  const year = Number(match[2]);
  const bce = match[1] === '-';
  if (!Number.isSafeInteger(year) || year === 0) return null;
  let precision = Number.isInteger(value.precision) ? Math.min(value.precision, 11) : 11;
  if (precision < 6) return null;
  const month = Number(match[3]);
  const day = Number(match[4]);
  if (precision >= 10 && !(month >= 1 && month <= 12)) precision = 9;
  if (precision === 11 && !(day >= 1 && day <= 31)) precision = 10;
  const era = bce ? ' BCE' : '';
  let text;
  if (precision === 11) text = `${months[month - 1]} ${day}, ${year}${era}`;
  else if (precision === 10) text = `${months[month - 1]} ${year}${era}`;
  else if (precision === 9) text = `${year}${era}`;
  else if (precision === 8) text = `${Math.floor(year / 10) * 10}s${era}`;
  else if (precision === 7) text = `${ordinal(Math.floor((year - 1) / 100) + 1)} century${era}`;
  else text = `${ordinal(Math.floor((year - 1) / 1000) + 1)} millennium${era}`;
  return precision >= 10 && value.calendarmodel === julian ? `${text} (Julian calendar)` : text;
}

// A Commons file name as Wikidata stores it (spaces, any script) to a thumbnail URL and its file page.
export function commonsFile(name, width = 240) {
  if (typeof name !== 'string') return null;
  const file = name.trim().replace(/^File:/i, '').replace(/ /g, '_');
  if (!file || /[\u0000-\u001f#<>[\]|{}]/.test(file)) return null;
  const encoded = encodeURIComponent(file);
  return {
    file: file.replace(/_/g, ' '),
    url: `https://commons.wikimedia.org/wiki/Special:FilePath/${encoded}?width=${width}`,
    page: `https://commons.wikimedia.org/wiki/File:${encoded}`
  };
}

// A statement with an end time (P582) that has a value no longer holds, such as a revoked heritage listing.
function ended(statement) {
  const ends = statement?.qualifiers?.P582;
  return Array.isArray(ends) && ends.some(snak => snak?.snaktype === 'value');
}

function itemId(value) {
  const id = typeof value?.id === 'string' ? value.id : Number.isInteger(value?.['numeric-id']) ? `Q${value['numeric-id']}` : null;
  return id && idPattern.test(id) ? id : null;
}

function firstDate(claims, property) {
  for (const { value } of values(claims, property)) {
    const text = formatWikidataTime(value);
    if (text) return text;
  }
  return null;
}

// The facts a popup shows, from the wbgetentities answer for `id`. `missing` marks an id Wikidata doesn't
// have; null means the answer wasn't a usable entity at all.
export function parseEntity(json, id) {
  const entity = pickEntity(json, id);
  if (!entity) return null;
  const itemIdText = typeof entity.id === 'string' && idPattern.test(entity.id) ? entity.id : id;
  if ('missing' in entity) return { id: itemIdText, missing: true, url: wikidataPage(itemIdText) };
  const claims = entity.claims && typeof entity.claims === 'object' ? entity.claims : {};
  const label = english(entity.labels);
  let image = null;
  for (const { statement, value } of values(claims, 'P18')) {
    image = commonsFile(value);
    if (!image) continue;
    const legend = (statement.qualifiers?.P2096 || []).map(snak => snak?.snaktype === 'value' ? snak.datavalue?.value : null)
      .find(text => text?.language === 'en' && typeof text.text === 'string' && text.text.trim());
    image.alt = legend?.text.trim() || label || image.file.replace(/\.[^.]+$/, '');
    break;
  }
  // Former designations, those with an end time, are left out.
  const current = values(claims, 'P1435').filter(({ statement }) => !ended(statement));
  const heritage = [...new Set(current.map(({ value }) => itemId(value)).filter(Boolean))].slice(0, maxHeritage);
  return {
    id: itemIdText,
    url: wikidataPage(itemIdText),
    label,
    description: english(entity.descriptions),
    image,
    inception: firstDate(claims, 'P571'),
    opened: firstDate(claims, 'P1619'),
    heritage
  };
}

// English labels from a labels-only wbgetentities answer, keyed by id.
export function parseLabels(json) {
  const labels = new Map();
  const entities = json?.entities && typeof json.entities === 'object' ? json.entities : {};
  for (const [key, entity] of Object.entries(entities)) {
    const label = english(entity?.labels);
    if (label && idPattern.test(key)) labels.set(key, label);
  }
  return labels;
}

// Heritage designations by label, with the Q-id where Wikidata has no English label.
export function heritageNames(ids, labels) {
  return ids.map(id => labels.get(id) || id);
}

async function getJson(fetchJson, url, signal) {
  const response = await fetchJson(url, { signal, credentials: 'omit' });
  if (!response.ok) throw new Error(`Wikidata answered ${response.status}`);
  const json = await response.json();
  if (json?.error) throw new Error(`Wikidata error ${json.error.code || ''}`.trim());
  return json;
}

// Loads and caches facts per Q-id for the session: at most two requests per item (the item, then one batch of
// heritage labels). A failed or cancelled load is forgotten so the next popup tries again.
export function createWikidataLoader(fetchJson = (url, options) => fetch(url, options)) {
  const cache = new Map();
  function load(id) {
    if (!idPattern.test(id)) return Promise.reject(new Error('Not a Wikidata item id'));
    if (cache.has(id)) return cache.get(id).promise;
    const controller = new AbortController();
    const entry = { controller, settled: false, facts: null };
    entry.promise = (async () => {
      const facts = parseEntity(await getJson(fetchJson, entityRequestUrl(id), controller.signal), id);
      if (!facts) throw new Error('Wikidata sent no item');
      let labels = new Map();
      const url = facts.heritage?.length ? labelsRequestUrl(facts.heritage) : null;
      if (url) {
        try {
          labels = parseLabels(await getJson(fetchJson, url, controller.signal));
        } catch (error) {
          if (controller.signal.aborted) throw error;
        }
      }
      return { ...facts, heritage: heritageNames(facts.heritage || [], labels) };
    })();
    entry.promise.then(facts => {
      entry.settled = true;
      entry.facts = facts;
    }, () => {
      entry.settled = true;
      if (cache.get(id) === entry) cache.delete(id);
    });
    cache.set(id, entry);
    return entry.promise;
  }
  return {
    load,
    // Facts already loaded, for drawing a reopened popup at once.
    cached(id) {
      return cache.get(id)?.facts || null;
    },
    // Stops a load still running, such as when its popup closes, and forgets it.
    cancel(id) {
      const entry = cache.get(id);
      if (!entry || entry.settled) return;
      cache.delete(id);
      entry.controller.abort();
    }
  };
}
