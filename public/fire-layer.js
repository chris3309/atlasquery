// NASA FIRMS active fire / thermal anomaly detections as keyless overlay tiles from NASA GIBS
// (Global Imagery Browse Services). GIBS serves one layer per sensor per UTC day, so the overlay always
// shows exactly one day of one sensor. No FIRMS MAP_KEY or other key is used.
// Tile URL pattern (WMTS REST, Web Mercator):
// https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/<Layer>/default/<YYYY-MM-DD>/<TileMatrixSet>/{z}/{y}/{x}.png

const gibsBase = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';
export const fireAttribution = 'Fire data: <a href="https://firms.modaps.eosdis.nasa.gov/">NASA FIRMS</a> via '
  + '<a href="https://nasa-gibs.github.io/gibs-api-docs/">GIBS</a>';

// levels are GoogleMapsCompatible_Level<N> tile matrix sets to try, in order. GIBS's capabilities could not be
// read while this was written, so the VIIRS layers try Level9 and then Level11 if no tile loads; MODIS uses Level9.
// launched is the satellite's launch date (Terra for MODIS); there are no detections from a sensor before it.
export const fireSensors = [
  {
    id: 'viirs-noaa20',
    label: 'VIIRS NOAA-20',
    layer: 'VIIRS_NOAA20_Thermal_Anomalies_375m_All',
    pixel: '375 m',
    levels: [9, 11],
    launched: '2017-11-18'
  },
  {
    id: 'viirs-snpp',
    label: 'VIIRS Suomi NPP',
    layer: 'VIIRS_SNPP_Thermal_Anomalies_375m_All',
    pixel: '375 m',
    levels: [9, 11],
    launched: '2011-10-28'
  },
  {
    id: 'modis',
    label: 'MODIS Terra + Aqua',
    layer: 'MODIS_Combined_Thermal_Anomalies_All',
    pixel: '1 km',
    levels: [9],
    launched: '1999-12-18'
  }
];

export const defaultFireSensor = fireSensors[0].id;
export const fireDayChoices = ['follow', 'yesterday', 'today'];

const dayPattern = /^(\d{4})-(\d{2})-(\d{2})$/;

// A YYYY-MM-DD string that names a real calendar day, or null.
export function validDay(day) {
  const match = dayPattern.exec(String(day ?? '').trim());
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === match[0] ? match[0] : null;
}

export function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

export function addDays(day, count) {
  const start = validDay(day);
  if (!start) return null;
  const date = new Date(`${start}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return utcDay(date);
}

export function sensorFor(id) {
  return fireSensors.find(sensor => sensor.id === id) ?? fireSensors[0];
}

// The UTC day the overlay shows. "follow" uses the time machine date when it is on and yesterday otherwise,
// because today's layer is still filling in as satellites pass. Days after today show today.
export function fireDay({ choice = 'follow', timeMachineDay = null, now = new Date() } = {}) {
  const today = utcDay(now);
  const yesterday = addDays(today, -1);
  let day;
  if (choice === 'today') day = today;
  else if (choice === 'yesterday') day = yesterday;
  else day = validDay(timeMachineDay) ?? yesterday;
  return day > today ? today : day;
}

// The Leaflet tile URL template for one sensor on one UTC day at one tile matrix level.
export function fireTileUrl(sensorId, day, level = sensorFor(sensorId).levels[0]) {
  const sensor = sensorFor(sensorId);
  const date = validDay(day);
  if (!date) throw new Error(`Not a valid day: ${day}`);
  if (!sensor.levels.includes(level)) throw new Error(`${sensor.layer} has no Level${level} tiles here.`);
  return `${gibsBase}/${sensor.layer}/default/${date}/GoogleMapsCompatible_Level${level}/{z}/{y}/{x}.png`;
}

// The next tile matrix level to try after one that loaded no tiles, or null when none is left.
export function nextFireLevel(sensorId, level) {
  const { levels } = sensorFor(sensorId);
  const position = levels.indexOf(level);
  return position >= 0 && position < levels.length - 1 ? levels[position + 1] : null;
}

// One line for the overlay's control: which day and sensor are shown, and why it may be empty.
export function describeFireView(sensorId, day, { now = new Date(), formatDay = value => value } = {}) {
  const sensor = sensorFor(sensorId);
  const date = validDay(day);
  if (!date) return '';
  if (date < sensor.launched) return `No ${sensor.label} detections before its launch on ${formatDay(sensor.launched)}.`;
  const partial = date === utcDay(now) ? ', still filling in' : '';
  return `${sensor.label} detections on ${formatDay(date)} (UTC day${partial}), ${sensor.pixel} pixels.`;
}
