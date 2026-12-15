// Esri World Imagery Wayback: dated releases of Esri's World Imagery basemap, each a keyless tile layer.
// The release list, tilemap walk and metadata query follow Esri's wayback-core library (Apache-2.0):
// https://github.com/Esri/wayback-core. The imagery itself is under Esri's terms of use.

export const waybackConfigUrl = 'https://s3-us-west-2.amazonaws.com/config.maptiles.arcgis.com/waybackconfig.json';
const serviceUrl = 'https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer';
export const waybackAttribution = 'Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community · '
  + '<a href="https://livingatlas.arcgis.com/wayback/">World Imagery Wayback</a>';

const titleDate = /\d{4}-\d{2}-\d{2}/;
const tileHost = /^https:\/\/wayback\.maptiles\.arcgis\.com\//;
const metadataHost = /^https:\/\/metadata\.maptiles\.arcgis\.com\//;

// Reads waybackconfig.json into releases sorted newest first. Release numbers are not in date order,
// so the date comes from each title, such as "World Imagery (Wayback 2026-11-18)".
export function parseReleases(config) {
  const releases = [];
  for (const [key, item] of Object.entries(config ?? {})) {
    const release = Number(key);
    const day = titleDate.exec(item?.itemTitle ?? '')?.[0];
    if (!Number.isInteger(release) || release <= 0 || !day) continue;
    if (!tileHost.test(item.itemURL ?? '') || !metadataHost.test(item.metadataLayerUrl ?? '')) continue;
    releases.push({
      release,
      day,
      tileUrl: item.itemURL.replace('{level}', '{z}').replace('{row}', '{y}').replace('{col}', '{x}'),
      metadataUrl: item.metadataLayerUrl.replace(/\/+$/, '')
    });
  }
  return releases.sort((left, right) => right.day.localeCompare(left.day) || right.release - left.release);
}

// The newest release published on or before a YYYY-MM-DD day, so the imagery shown could have been
// seen on that day. Days before the first release get the oldest one. Releases are sorted newest first.
export function releaseForDay(releases, day) {
  if (!releases.length) return null;
  if (!day) return releases[0];
  return releases.find(item => item.day <= day) ?? releases[releases.length - 1];
}

export function tileFor(lat, lon, zoom) {
  const scale = 2 ** zoom;
  const radians = lat * Math.PI / 180;
  const clamp = value => Math.min(scale - 1, Math.max(0, Math.floor(value)));
  return {
    z: zoom,
    x: clamp((lon + 180) / 360 * scale),
    y: clamp((1 - Math.log(Math.tan(radians) + 1 / Math.cos(radians)) / Math.PI) / 2 * scale)
  };
}

export function tilemapUrl(release, { z, y, x }) {
  return `${serviceUrl}/tilemap/${release}/${z}/${y}/${x}`;
}

// The metadata service has sublayers 0 to 13 for tiles from zoom 23 down to zoom 10.
export function metadataLayer(zoom) {
  return Math.min(13, Math.max(0, 23 - Math.round(zoom)));
}

export function metadataQueryUrl(release, lat, lon, zoom) {
  const params = new URLSearchParams({
    f: 'json',
    where: '1=1',
    outFields: 'SRC_DATE2,NICE_DESC,SRC_DESC,SAMP_RES,SRC_ACC',
    geometry: JSON.stringify({ spatialReference: { wkid: 4326 }, x: lon, y: lat }),
    returnGeometry: 'false',
    geometryType: 'esriGeometryPoint',
    spatialRel: 'esriSpatialRelIntersects'
  });
  return `${release.metadataUrl}/${metadataLayer(zoom)}/query?${params}`;
}

// Capture date (YYYY-MM-DD, UTC), provider, source and resolution in meters from a metadata query.
export function readMetadata(response) {
  if (response?.error) throw new Error(response.error.message || 'Esri imagery metadata query failed.');
  const attributes = response?.features?.[0]?.attributes;
  if (!attributes) return null;
  const time = Number(attributes.SRC_DATE2);
  const resolution = Number(attributes.SAMP_RES);
  return {
    captured: Number.isFinite(time) && time > 0 ? new Date(time).toISOString().slice(0, 10) : null,
    provider: typeof attributes.NICE_DESC === 'string' ? attributes.NICE_DESC : '',
    source: typeof attributes.SRC_DESC === 'string' ? attributes.SRC_DESC : '',
    resolution: Number.isFinite(resolution) && resolution > 0 ? resolution : null
  };
}

async function getJson(fetcher, url, signal) {
  const response = await fetcher(url, { signal });
  if (!response.ok) throw new Error(`Esri Wayback answered ${response.status}.`);
  return response.json();
}

export async function loadReleases(fetcher = fetch, signal) {
  const releases = parseReleases(await getJson(fetcher, waybackConfigUrl, signal));
  if (!releases.length) throw new Error('Esri Wayback returned no imagery releases.');
  return releases;
}

// Releases whose tile at this spot differs from the release before it, oldest first.
// Starting from the newest release, each tilemap answer names the release that last changed the tile
// ("select") and its size in bytes; the walk continues from the release before that one. Consecutive
// changes with the same byte size are treated as the same image and only the oldest is kept, which is
// wayback-core's size-only shortcut; it skips downloading the tiles to compare them.
export async function findImageryChanges(releases, tile, { fetcher = fetch, signal, maxSteps = 250 } = {}) {
  const index = new Map(releases.map((item, position) => [item.release, position]));
  const changes = [];
  let position = 0;
  for (let step = 0; step < maxSteps && position < releases.length; step++) {
    const asked = releases[position].release;
    const answer = await getJson(fetcher, tilemapUrl(asked, tile), signal);
    if (!answer?.data?.[0]) break;
    const holder = Number(answer.select?.[0]) || asked;
    const at = index.get(holder) ?? position;
    changes.push({ ...releases[at], size: Number(answer.size?.[0]) || 0 });
    position = Math.max(at, position) + 1;
  }
  const unique = [];
  for (const change of changes.reverse()) {
    const last = unique[unique.length - 1];
    if (last && change.size && last.size === change.size) continue;
    unique.push(change);
  }
  return unique;
}

// Every distinct image Esri has published at a point, oldest first, each with its capture metadata.
export async function imageryHistory(releases, lat, lon, zoom, { fetcher = fetch, signal } = {}) {
  const level = Math.min(19, Math.max(10, Math.round(zoom)));
  const changes = await findImageryChanges(releases, tileFor(lat, lon, level), { fetcher, signal });
  const history = new Array(changes.length);
  let next = 0;
  // Four metadata queries at a time, so a spot with many changes doesn't flood Esri's service.
  const worker = async () => {
    while (next < changes.length) {
      const position = next++;
      const change = changes[position];
      let metadata = null;
      try {
        metadata = readMetadata(await getJson(fetcher, metadataQueryUrl(change, lat, lon, level), signal));
      } catch (error) {
        if (signal?.aborted) throw error;
      }
      history[position] = { release: change.release, day: change.day, metadata };
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, changes.length) }, worker));
  return history;
}
