import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  commonsFile, createWikidataLoader, entityRequestUrl, formatWikidataTime, heritageNames, labelsRequestUrl, maxHeritage,
  parseEntity, parseLabels, pickEntity, rankedStatements, snakValue, wikidataId, wikidataPage
} from '../public/wikidata.js';

const entityJson = JSON.parse(await readFile(new URL('./fixtures/wikidata-entity.json', import.meta.url), 'utf8'));
const labelsJson = JSON.parse(await readFile(new URL('./fixtures/wikidata-labels.json', import.meta.url), 'utf8'));
const mulJson = JSON.parse(await readFile(new URL('./fixtures/wikidata-mul.json', import.meta.url), 'utf8'));
const time = (value, precision, calendarmodel = 'http://www.wikidata.org/entity/Q1985727') => ({ time: value, precision, calendarmodel });

test('takes only strictly valid Q-ids from a wikidata tag', () => {
  assert.equal(wikidataId('Q12345'), 'Q12345');
  assert.equal(wikidataId(' Q1 '), 'Q1');
  assert.equal(wikidataId('Q1;Q2'), 'Q1');
  assert.equal(wikidataId('Q1; Q2'), 'Q1');
  assert.equal(wikidataId('nonsense;Q7'), 'Q7');
  for (const bad of ['q12345', 'Q0', 'Q012', 'Q', 'P31', 'L123', 'Q12 345', 'Q12a', 'https://www.wikidata.org/wiki/Q42', 'Q42#x', 'Q1234567890123', '', ';', undefined, null, 42, ['Q1']]) {
    assert.equal(wikidataId(bad), null, String(bad));
  }
});

test('builds keyless CORS requests for the item and one batch of labels', () => {
  const entity = new URL(entityRequestUrl('Q42'));
  assert.equal(entity.origin + entity.pathname, 'https://www.wikidata.org/w/api.php');
  assert.equal(entity.searchParams.get('action'), 'wbgetentities');
  assert.equal(entity.searchParams.get('ids'), 'Q42');
  assert.equal(entity.searchParams.get('props'), 'labels|descriptions|claims');
  assert.equal(entity.searchParams.get('languages'), 'en');
  assert.equal(entity.searchParams.get('languagefallback'), '1');
  assert.equal(entity.searchParams.get('origin'), '*');
  assert.equal(entity.searchParams.get('format'), 'json');
  const labels = new URL(labelsRequestUrl(['Q1', 'Q2', 'Q1', 'bad', 'Q3']));
  assert.equal(labels.searchParams.get('ids'), 'Q1|Q2|Q3');
  assert.equal(labels.searchParams.get('props'), 'labels');
  assert.equal(labels.searchParams.get('languages'), 'en');
  assert.equal(labels.searchParams.get('languagefallback'), '1');
  assert.equal(labelsRequestUrl([]), null);
  assert.equal(labelsRequestUrl(['nope']), null);
  const many = Array.from({ length: 70 }, (_, index) => `Q${index + 1}`);
  assert.equal(new URL(labelsRequestUrl(many)).searchParams.get('ids').split('|').length, 50);
  assert.equal(wikidataPage('Q42'), 'https://www.wikidata.org/wiki/Q42');
});

test('reads label, description, image, dates and heritage from an item', () => {
  const facts = parseEntity(entityJson, 'Q4242');
  assert.equal(facts.id, 'Q4242');
  assert.equal(facts.url, 'https://www.wikidata.org/wiki/Q4242');
  assert.equal(facts.label, 'Example Arch');
  assert.equal(facts.description, 'monument in an example city');
  // The preferred image wins over the normal one, and the deprecated one is never used.
  assert.equal(facts.image.file, 'Arche de Saint-Étienne – vue 2.jpg');
  assert.equal(facts.image.url, 'https://commons.wikimedia.org/wiki/Special:FilePath/Arche_de_Saint-%C3%89tienne_%E2%80%93_vue_2.jpg?width=240');
  assert.equal(facts.image.alt, 'The arch seen from the river');
  // The preferred inception is "unknown value", so the normal one is shown.
  assert.equal(facts.inception, 'February 12, 1963');
  assert.equal(facts.opened, 'June 1967');
  // Preferred first, deprecated, "no value" and former (end-dated) left out, numeric-id read when id is absent.
  assert.deepEqual(facts.heritage, ['Q811165', 'Q9259']);
});

test('ranks statements preferred first and drops deprecated ones', () => {
  const claims = { P1: [{ rank: 'normal', n: 1 }, { rank: 'deprecated', n: 2 }, { rank: 'preferred', n: 3 }, null, { rank: 'normal', n: 4 }] };
  assert.deepEqual(rankedStatements(claims, 'P1').map(statement => statement.n), [3, 1, 4]);
  assert.deepEqual(rankedStatements(claims, 'P2'), []);
  assert.deepEqual(rankedStatements(undefined, 'P1'), []);
  assert.deepEqual(rankedStatements({ P1: 'oops' }, 'P1'), []);
});

test('treats no value, unknown value and malformed snaks as nothing', () => {
  assert.equal(snakValue({ mainsnak: { snaktype: 'novalue' } }), null);
  assert.equal(snakValue({ mainsnak: { snaktype: 'somevalue' } }), null);
  assert.equal(snakValue({ mainsnak: { snaktype: 'value' } }), null);
  assert.equal(snakValue({}), null);
  assert.equal(snakValue(null), null);
  assert.equal(snakValue({ mainsnak: { snaktype: 'value', datavalue: { value: 'x.jpg' } } }), 'x.jpg');
});

test('an item with no claims or English text still gives its link', () => {
  const facts = parseEntity({ entities: { Q5: { id: 'Q5', labels: { de: { language: 'de', value: 'Mensch' } } } } }, 'Q5');
  assert.deepEqual(facts, { id: 'Q5', url: 'https://www.wikidata.org/wiki/Q5', label: null, description: null, image: null, inception: null, opened: null, heritage: [] });
});

test('marks missing items and rejects answers that hold no entity', () => {
  assert.deepEqual(parseEntity({ entities: { Q999999999: { id: 'Q999999999', missing: '' } } }, 'Q999999999'),
    { id: 'Q999999999', missing: true, url: 'https://www.wikidata.org/wiki/Q999999999' });
  assert.equal(parseEntity({ error: { code: 'no-such-entity' } }, 'Q1'), null);
  assert.equal(parseEntity(null, 'Q1'), null);
  assert.equal(parseEntity('<html>', 'Q1'), null);
  assert.equal(parseEntity({ entities: {} }, 'Q1'), null);
});

test('follows a redirect to the item the API answered with', () => {
  const json = { entities: { Q20: { id: 'Q20', labels: { en: { value: 'Target' } }, claims: {} } } };
  assert.equal(pickEntity(json, 'Q10').id, 'Q20');
  const facts = parseEntity(json, 'Q10');
  assert.equal(facts.id, 'Q20');
  assert.equal(facts.url, 'https://www.wikidata.org/wiki/Q20');
  assert.equal(pickEntity({ entities: { Q1: {}, Q2: {} } }, 'Q3'), null);
});

test('image alt text falls back to the label, then the file name', () => {
  const item = (labels, legend) => ({ entities: { Q1: { id: 'Q1', labels, claims: { P18: [{ rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: 'Tour Eiffel 2010.jpeg' } }, qualifiers: legend } ] } } } });
  assert.equal(parseEntity(item({ en: { value: 'Eiffel Tower' } }), 'Q1').image.alt, 'Eiffel Tower');
  assert.equal(parseEntity(item({}), 'Q1').image.alt, 'Tour Eiffel 2010');
  assert.equal(parseEntity(item({}, { P2096: [{ snaktype: 'value', datavalue: { value: { language: 'en', text: '  ' } } }] }), 'Q1').image.alt, 'Tour Eiffel 2010');
});

test('skips an unusable image file name for the next one', () => {
  const json = { entities: { Q1: { id: 'Q1', claims: { P18: [
    { rank: 'preferred', mainsnak: { snaktype: 'value', datavalue: { value: 'bad|name.jpg' } } },
    { rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: 'Good.png' } } }
  ] } } } };
  assert.equal(parseEntity(json, 'Q1').image.file, 'Good.png');
});

test('builds Commons thumbnail and file page URLs from stored file names', () => {
  assert.deepEqual(commonsFile('Gateway Arch.jpg'), {
    file: 'Gateway Arch.jpg',
    url: 'https://commons.wikimedia.org/wiki/Special:FilePath/Gateway_Arch.jpg?width=240',
    page: 'https://commons.wikimedia.org/wiki/File:Gateway_Arch.jpg'
  });
  assert.equal(commonsFile('東京タワー.jpg', 320).url, 'https://commons.wikimedia.org/wiki/Special:FilePath/%E6%9D%B1%E4%BA%AC%E3%82%BF%E3%83%AF%E3%83%BC.jpg?width=320');
  assert.equal(commonsFile('File:A & B? (1).jpg').url, 'https://commons.wikimedia.org/wiki/Special:FilePath/A_%26_B%3F_(1).jpg?width=240');
  assert.equal(commonsFile('A/B.jpg').url, 'https://commons.wikimedia.org/wiki/Special:FilePath/A%2FB.jpg?width=240');
  for (const bad of ['', '   ', 'File:', 'a#b.jpg', 'a<b>.jpg', 'line\nbreak.jpg', null, 7, { file: 'x' }]) {
    assert.equal(commonsFile(bad), null, String(bad));
  }
});

test('formats dates by precision', () => {
  assert.equal(formatWikidataTime(time('+1965-10-28T00:00:00Z', 11)), 'October 28, 1965');
  assert.equal(formatWikidataTime(time('+1965-10-00T00:00:00Z', 10)), 'October 1965');
  assert.equal(formatWikidataTime(time('+1965-00-00T00:00:00Z', 9)), '1965');
  assert.equal(formatWikidataTime(time('+1965-01-01T00:00:00Z', 9)), '1965');
  assert.equal(formatWikidataTime(time('+0800-12-25T00:00:00Z', 11)), 'December 25, 800');
  assert.equal(formatWikidataTime(time('+1960-00-00T00:00:00Z', 8)), '1960s');
  assert.equal(formatWikidataTime(time('+1901-00-00T00:00:00Z', 7)), '20th century');
  assert.equal(formatWikidataTime(time('+2000-00-00T00:00:00Z', 7)), '20th century');
  assert.equal(formatWikidataTime(time('+1111-00-00T00:00:00Z', 7)), '12th century');
  assert.equal(formatWikidataTime(time('+1200-00-00T00:00:00Z', 6)), '2nd millennium');
  // Finer than a day (hours, minutes) shows the day.
  assert.equal(formatWikidataTime(time('+2001-09-11T12:46:00Z', 14)), 'September 11, 2001');
});

test('falls back to a coarser precision when month or day is 00', () => {
  assert.equal(formatWikidataTime(time('+1965-00-00T00:00:00Z', 11)), '1965');
  assert.equal(formatWikidataTime(time('+1965-07-00T00:00:00Z', 11)), 'July 1965');
  assert.equal(formatWikidataTime(time('+1965-00-00T00:00:00Z', 10)), '1965');
  assert.equal(formatWikidataTime(time('+1965-13-01T00:00:00Z', 11)), '1965');
});

test('formats BCE dates in historical numbering', () => {
  assert.equal(formatWikidataTime(time('-0044-03-15T00:00:00Z', 11, 'http://www.wikidata.org/entity/Q1985786')), 'March 15, 44 BCE (Julian calendar)');
  assert.equal(formatWikidataTime(time('-0500-00-00T00:00:00Z', 9)), '500 BCE');
  assert.equal(formatWikidataTime(time('-0001-00-00T00:00:00Z', 9)), '1 BCE');
  assert.equal(formatWikidataTime(time('-2560-00-00T00:00:00Z', 8)), '2560s BCE');
  assert.equal(formatWikidataTime(time('-0450-00-00T00:00:00Z', 7)), '5th century BCE');
  assert.equal(formatWikidataTime(time('-3000-00-00T00:00:00Z', 6)), '3rd millennium BCE');
});

test('marks Julian dates only when they name a month or day', () => {
  const jul = 'http://www.wikidata.org/entity/Q1985786';
  assert.equal(formatWikidataTime(time('+1066-10-14T00:00:00Z', 11, jul)), 'October 14, 1066 (Julian calendar)');
  assert.equal(formatWikidataTime(time('+1066-00-00T00:00:00Z', 9, jul)), '1066');
});

test('refuses times it cannot read', () => {
  for (const bad of [null, {}, { time: 1965 }, { time: '1965-10-28' }, { time: '+0000-00-00T00:00:00Z', precision: 9 }, { time: '+1965-10-28T00:00:00Z', precision: 3 }, { time: '+99999999999999999-00-00T00:00:00Z', precision: 9 }]) {
    assert.equal(formatWikidataTime(bad), null, JSON.stringify(bad));
  }
  // A missing precision is read as a day.
  assert.equal(formatWikidataTime({ time: '+1965-10-28T00:00:00Z' }), 'October 28, 1965');
});

test('reads heritage labels and keeps the id where there is no English label', () => {
  const labels = parseLabels(labelsJson);
  assert.equal(labels.get('Q811165'), 'Example national landmark');
  assert.equal(labels.has('Q9259'), false);
  assert.deepEqual(heritageNames(['Q811165', 'Q9259'], labels), ['Example national landmark', 'Q9259']);
  assert.equal(parseLabels(null).size, 0);
  assert.equal(parseLabels({ entities: { bad: { labels: { en: { value: 'x' } } } } }).size, 0);
});

test('reads a default mul label that language fallback returns under en', () => {
  const facts = parseEntity(mulJson, 'Q5555');
  assert.equal(mulJson.entities.Q5555.labels.en.language, 'mul');
  assert.equal(facts.label, 'Example Tower');
  assert.equal(facts.description, 'tower in an example town');
  assert.equal(facts.image, null);
  const labels = parseLabels(mulJson);
  assert.equal(labels.get('Q6666'), 'Example heritage register');
  assert.deepEqual(heritageNames(['Q6666'], labels), ['Example heritage register']);
});

test('leaves out former heritage designations that have an end time', () => {
  const designation = (id, qualifiers) => ({ rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: { id } } }, ...(qualifiers && { qualifiers }) });
  const end = snaktype => ({ P582: [{ snaktype, property: 'P582', ...(snaktype === 'value' && { datavalue: { value: { time: '+2001-01-01T00:00:00Z', precision: 9 } } }) }] });
  const claims = {
    P1435: [
      designation('Q1', end('value')),
      designation('Q2'),
      designation('Q3', end('novalue')),
      designation('Q4', { P580: [{ snaktype: 'value', datavalue: { value: { time: '+1990-01-01T00:00:00Z', precision: 9 } } }] }),
      designation('Q5', { P582: [] })
    ]
  };
  const facts = parseEntity({ entities: { Q9: { id: 'Q9', claims } } }, 'Q9');
  assert.deepEqual(facts.heritage, ['Q2', 'Q3', 'Q4', 'Q5']);
  // The fixture's end-dated preferred designation is not shown either.
  assert.equal(parseEntity(entityJson, 'Q4242').heritage.includes('Q916475'), false);
});

test('keeps at most a few heritage designations', () => {
  const statements = Array.from({ length: 8 }, (_, index) => ({ rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: { id: `Q${index + 1}` } } } }));
  statements.push({ rank: 'normal', mainsnak: { snaktype: 'value', datavalue: { value: { id: 'P31' } } } });
  const facts = parseEntity({ entities: { Q1: { id: 'Q1', claims: { P1435: statements } } } }, 'Q1');
  assert.equal(facts.heritage.length, maxHeritage);
  assert.deepEqual(facts.heritage, ['Q1', 'Q2', 'Q3', 'Q4', 'Q5']);
});

function fakeFetch(routes) {
  const calls = [];
  const fetchJson = async (url, options) => {
    calls.push({ url, options });
    const ids = new URL(url).searchParams.get('ids');
    const props = new URL(url).searchParams.get('props');
    const route = routes[`${props}:${ids}`];
    if (!route) throw new Error(`unexpected ${url}`);
    return route(options);
  };
  return { calls, fetchJson };
}
const ok = json => () => ({ ok: true, status: 200, json: async () => json });

test('loads an item and its heritage labels in two requests, then serves it from the cache', async () => {
  const { calls, fetchJson } = fakeFetch({
    'labels|descriptions|claims:Q4242': ok(entityJson),
    'labels:Q811165|Q9259': ok(labelsJson)
  });
  const loader = createWikidataLoader(fetchJson);
  assert.equal(loader.cached('Q4242'), null);
  const facts = await loader.load('Q4242');
  assert.equal(facts.label, 'Example Arch');
  assert.deepEqual(facts.heritage, ['Example national landmark', 'Q9259']);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.credentials, 'omit');
  assert.ok(calls[0].options.signal);
  assert.equal(await loader.load('Q4242'), facts);
  assert.equal(loader.cached('Q4242'), facts);
  assert.equal(calls.length, 2);
});

test('skips the labels request when there is no heritage designation', async () => {
  const { calls, fetchJson } = fakeFetch({ 'labels|descriptions|claims:Q5': ok({ entities: { Q5: { id: 'Q5', labels: { en: { value: 'human' } }, claims: {} } } }) });
  const facts = await createWikidataLoader(fetchJson).load('Q5');
  assert.equal(facts.label, 'human');
  assert.equal(calls.length, 1);
});

test('shows heritage ids when the labels request fails', async () => {
  const { fetchJson } = fakeFetch({
    'labels|descriptions|claims:Q4242': ok(entityJson),
    'labels:Q811165|Q9259': () => ({ ok: false, status: 503, json: async () => ({}) })
  });
  const facts = await createWikidataLoader(fetchJson).load('Q4242');
  assert.deepEqual(facts.heritage, ['Q811165', 'Q9259']);
});

test('a failed load rejects and is retried on the next request', async () => {
  let fail = true;
  const { calls, fetchJson } = fakeFetch({
    'labels|descriptions|claims:Q5': () => {
      if (fail) throw new TypeError('Failed to fetch');
      return ok({ entities: { Q5: { id: 'Q5', claims: {} } } })();
    }
  });
  const loader = createWikidataLoader(fetchJson);
  await assert.rejects(loader.load('Q5'), /Failed to fetch/);
  assert.equal(loader.cached('Q5'), null);
  fail = false;
  assert.equal((await loader.load('Q5')).id, 'Q5');
  assert.equal(calls.length, 2);
});

test('HTTP errors, API errors and non-entity answers reject', async () => {
  const routes = {
    'labels|descriptions|claims:Q1': () => ({ ok: false, status: 500, json: async () => ({}) }),
    'labels|descriptions|claims:Q2': ok({ error: { code: 'maxlag', info: 'Waiting' } }),
    'labels|descriptions|claims:Q3': ok({ entities: {} }),
    'labels|descriptions|claims:Q4': () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } })
  };
  const loader = createWikidataLoader(fakeFetch(routes).fetchJson);
  await assert.rejects(loader.load('Q1'), /500/);
  await assert.rejects(loader.load('Q2'), /maxlag/);
  await assert.rejects(loader.load('Q3'), /no item/);
  await assert.rejects(loader.load('Q4'), SyntaxError);
});

test('refuses invalid ids without a request', async () => {
  const { calls, fetchJson } = fakeFetch({});
  const loader = createWikidataLoader(fetchJson);
  await assert.rejects(loader.load('q5'));
  await assert.rejects(loader.load('Q5|Q6'));
  assert.equal(calls.length, 0);
});

test('cancelling a running load aborts its request and forgets it', async () => {
  let seen;
  const { fetchJson } = fakeFetch({
    'labels|descriptions|claims:Q7': options => new Promise((resolve, reject) => {
      seen = options.signal;
      options.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    })
  });
  const loader = createWikidataLoader(fetchJson);
  const pending = loader.load('Q7');
  await Promise.resolve();
  loader.cancel('Q7');
  assert.equal(seen.aborted, true);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(loader.cached('Q7'), null);
  // The next load starts a fresh request.
  const again = loader.load('Q7');
  assert.notEqual(again, pending);
  loader.cancel('Q7');
  await assert.rejects(again, { name: 'AbortError' });
});

test('cancelling a finished load keeps it cached', async () => {
  const { calls, fetchJson } = fakeFetch({ 'labels|descriptions|claims:Q5': ok({ entities: { Q5: { id: 'Q5', claims: {} } } }) });
  const loader = createWikidataLoader(fetchJson);
  const facts = await loader.load('Q5');
  loader.cancel('Q5');
  loader.cancel('Q99');
  assert.equal(loader.cached('Q5'), facts);
  await loader.load('Q5');
  assert.equal(calls.length, 1);
});
