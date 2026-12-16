// NASA GIBS daily satellite imagery: one global true-color mosaic per day, served as keyless WMTS tiles.
// https://www.earthdata.nasa.gov/gibs. The imagery is NASA open data.

const wmtsRoot = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
export const gibsAttribution = 'Imagery: <a href="https://www.earthdata.nasa.gov/gibs">NASA EOSDIS GIBS</a>';

// The GoogleMapsCompatible_Level9 tile matrix set stops at zoom 9 (about 300 m per pixel at the equator);
// the map enlarges those tiles beyond it.
export const gibsLayers = [
  {
    id: 'MODIS_Terra_CorrectedReflectance_TrueColor',
    label: 'MODIS Terra',
    start: '2000-02-24',
    matrixSet: 'GoogleMapsCompatible_Level9',
    maxNativeZoom: 9
  },
  {
    id: 'VIIRS_SNPP_CorrectedReflectance_TrueColor',
    label: 'VIIRS Suomi NPP',
    start: '2015-11-24',
    matrixSet: 'GoogleMapsCompatible_Level9',
    maxNativeZoom: 9
  }
];

const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const dayMs = 86400000;

export function gibsLayer(id) {
  return gibsLayers.find(layer => layer.id === id) ?? gibsLayers[0];
}

// The UTC calendar day of a Date as YYYY-MM-DD. GIBS daily layers are keyed by UTC day.
export function utcDay(date) {
  return new Date(date).toISOString().slice(0, 10);
}

// Today's mosaic fills in through the day as passes arrive, so the newest day shown is yesterday (UTC).
export function latestDay(now = new Date()) {
  return utcDay(new Date(now).getTime() - dayMs);
}

// A YYYY-MM-DD string that names a real calendar day, or null.
export function readDay(text) {
  const value = String(text ?? '').trim();
  const match = datePattern.exec(value);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return utcDay(date) === value ? value : null;
}

// The day to show for a layer: a valid day kept between the layer's first day and yesterday, or
// yesterday when there is none. clamped says which limit moved it, if any.
export function clampDay(layer, day, now = new Date()) {
  const last = latestDay(now);
  const first = layer.start <= last ? layer.start : last;
  const valid = readDay(day);
  if (!valid) return { day: last, clamped: null };
  if (valid < first) return { day: first, clamped: 'start' };
  if (valid > last) return { day: last, clamped: 'end' };
  return { day: valid, clamped: null };
}

// With follow on, the time machine day (yesterday when it is off); otherwise the picked day.
export function gibsDay(layer, { follow = true, timeMachineDay = null, pickedDay = null, now = new Date() } = {}) {
  return clampDay(layer, follow ? timeMachineDay : pickedDay, now);
}

// A Leaflet tile URL template for one layer and day.
export function gibsTileUrl(layer, day) {
  const valid = readDay(day);
  if (!valid) throw new Error('GIBS imagery needs a YYYY-MM-DD day.');
  return `${wmtsRoot}/${encodeURIComponent(layer.id)}/default/${valid}/${layer.matrixSet}/{z}/{y}/{x}.jpg`;
}
