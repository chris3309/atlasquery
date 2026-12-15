import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findImageryChanges, imageryHistory, loadReleases, metadataLayer, metadataQueryUrl, parseReleases, readMetadata, releaseForDay, tileFor, tilemapUrl, waybackConfigUrl } from '../public/wayback.js';

const entry = (day, release, year = day.slice(0, 4)) => ({
  itemID: 'id' + release,
  itemTitle: `World Imagery (Wayback ${day})`,
  itemURL: `https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/${release}/{level}/{row}/{col}`,
  metadataLayerUrl: `https://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_${year}_r01/MapServer`,
  metadataLayerItemID: 'meta' + release,
  layerIdentifier: 'WB_' + release
});

// Release numbers in Esri's file are not in date order, as here.
const config = {
  3692: entry('2026-11-18', 3692),
  43291: entry('2026-10-29', 43291),
  64776: entry('2023-08-31', 64776),
  10: entry('2014-02-20', 10)
};
const releases = parseReleases(config);

test('reads the release list newest first by the date in each title', () => {
  assert.deepEqual(releases.map(item => item.day), ['2026-11-18', '2026-10-29', '2023-08-31', '2014-02-20']);
  assert.equal(releases[0].release, 3692);
  assert.equal(releases[0].tileUrl, 'https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/3692/{z}/{y}/{x}');
  assert.equal(releases[0].metadataUrl, 'https://metadata.maptiles.arcgis.com/arcgis/rest/services/World_Imagery_Metadata_2026_r01/MapServer');
});

test('skips entries that are malformed or point anywhere but Esri', () => {
  const parsed = parseReleases({
    ...config,
    extra: entry('2020-01-01', 5),
    77: { ...entry('2020-01-01', 77), itemTitle: 'World Imagery' },
    78: { ...entry('2020-01-01', 78), itemURL: 'https://example.com/{level}/{row}/{col}' },
    79: { ...entry('2020-01-01', 79), metadataLayerUrl: 'http://metadata.maptiles.arcgis.com/x' },
    80: null
  });
  assert.equal(parsed.length, 4);
  assert.deepEqual(parseReleases(null), []);
});

test('follows the time machine with the newest release on or before its date', () => {
  assert.equal(releaseForDay(releases, null).day, '2026-11-18');
  assert.equal(releaseForDay(releases, '2026-11-18').day, '2026-11-18');
  assert.equal(releaseForDay(releases, '2026-11-17').day, '2026-10-29');
  assert.equal(releaseForDay(releases, '2019-06-01').day, '2014-02-20');
  assert.equal(releaseForDay(releases, '2013-01-01').day, '2014-02-20');
  assert.equal(releaseForDay([], '2020-01-01'), null);
});

test('finds the web mercator tile under a point', () => {
  assert.deepEqual(tileFor(38.627, -90.1994, 17), { z: 17, x: 32695, y: 50267 });
  assert.deepEqual(tileFor(0, 0, 1), { z: 1, x: 1, y: 1 });
  assert.deepEqual(tileFor(85.1, 179.9999, 2), { z: 2, x: 3, y: 0 });
});

test('builds tilemap and metadata query addresses as wayback-core does', () => {
  assert.equal(tilemapUrl(3692, { z: 17, y: 50267, x: 32695 }), 'https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tilemap/3692/17/50267/32695');
  assert.equal(metadataLayer(23), 0);
  assert.equal(metadataLayer(17), 6);
  assert.equal(metadataLayer(10), 13);
  assert.equal(metadataLayer(4), 13);
  const url = new URL(metadataQueryUrl(releases[0], 38.627, -90.1994, 17));
  assert.equal(url.pathname, '/arcgis/rest/services/World_Imagery_Metadata_2026_r01/MapServer/6/query');
  assert.equal(url.searchParams.get('outFields'), 'SRC_DATE2,NICE_DESC,SRC_DESC,SAMP_RES,SRC_ACC');
  assert.deepEqual(JSON.parse(url.searchParams.get('geometry')), { spatialReference: { wkid: 4326 }, x: -90.1994, y: 38.627 });
});

test('reads capture date, provider and resolution from a metadata answer', () => {
  const answer = { features: [{ attributes: { SRC_DATE2: Date.UTC(2019, 5, 3), NICE_DESC: 'Maxar', SRC_DESC: 'WV02', SAMP_RES: 0.3, SRC_ACC: 5 } }] };
  assert.deepEqual(readMetadata(answer), { captured: '2019-06-03', provider: 'Maxar', source: 'WV02', resolution: 0.3 });
  assert.equal(readMetadata({ features: [] }), null);
  assert.deepEqual(readMetadata({ features: [{ attributes: { SRC_DATE2: null, SAMP_RES: 'x' } }] }), { captured: null, provider: '', source: '', resolution: null });
  assert.throws(() => readMetadata({ error: { message: 'Invalid query' } }), /Invalid query/);
});

// A fake Esri service: tilemap answers keyed by release number, and metadata answers keyed by layer path.
function fakeEsri(tilemaps, metadata = {}) {
  const requests = [];
  const fetcher = async url => {
    requests.push(url);
    const tilemap = /tilemap\/(\d+)\//.exec(url);
    const body = tilemap ? tilemaps[tilemap[1]] ?? { data: [0] }
      : url === waybackConfigUrl ? config
        : metadata[/Metadata_(\d{4})/.exec(url)?.[1]] ?? { features: [] };
    return { ok: true, status: 200, json: async () => body };
  };
  return { fetcher, requests };
}

test('walks back through the releases that changed a tile, oldest first', async () => {
  const { fetcher, requests } = fakeEsri({
    3692: { data: [1], select: [43291], size: [5000] },
    64776: { data: [1], size: [4000] },
    10: { data: [1], size: [3000] }
  });
  const changes = await findImageryChanges(releases, { z: 17, y: 1, x: 2 }, { fetcher });
  assert.deepEqual(changes.map(item => item.day), ['2014-02-20', '2023-08-31', '2026-10-29']);
  assert.equal(requests.length, 3);
  assert.match(requests[1], /tilemap\/64776\/17\/1\/2$/);
});

test('treats consecutive changes of the same byte size as one image, keeping the oldest', async () => {
  const { fetcher } = fakeEsri({
    3692: { data: [1], size: [5000] },
    43291: { data: [1], size: [4000] },
    64776: { data: [1], size: [4000] },
    10: { data: [0] }
  });
  const changes = await findImageryChanges(releases, { z: 17, y: 1, x: 2 }, { fetcher });
  assert.deepEqual(changes.map(item => item.day), ['2023-08-31', '2026-11-18']);
});

test('reports no history where Esri has no tile', async () => {
  const { fetcher } = fakeEsri({});
  assert.deepEqual(await findImageryChanges(releases, { z: 17, y: 1, x: 2 }, { fetcher }), []);
});

test('adds the capture date to each change, and keeps a change whose metadata fails', async () => {
  const { fetcher } = fakeEsri(
    { 3692: { data: [1], select: [64776], size: [5000] }, 10: { data: [1], size: [3000] } },
    { 2023: { features: [{ attributes: { SRC_DATE2: Date.UTC(2023, 2, 9), NICE_DESC: 'Vexcel', SAMP_RES: 0.15 } }] }, 2014: { error: { message: 'down' } } }
  );
  const history = await imageryHistory(releases, 38.627, -90.1994, 17.4, { fetcher });
  assert.deepEqual(history, [
    { release: 10, day: '2014-02-20', metadata: null },
    { release: 64776, day: '2023-08-31', metadata: { captured: '2023-03-09', provider: 'Vexcel', source: '', resolution: 0.15 } }
  ]);
});

test('loads releases and reports a failed request', async () => {
  const { fetcher } = fakeEsri({});
  assert.equal((await loadReleases(fetcher)).length, 4);
  await assert.rejects(loadReleases(async () => ({ ok: false, status: 503 })), /answered 503/);
  await assert.rejects(loadReleases(async () => ({ ok: true, json: async () => ({}) })), /no imagery releases/);
});
