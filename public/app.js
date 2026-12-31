import { examples, prepareOverpassRequest, templateQuery } from './query.js';
import { aiInstructions, churchClueExample, compileAreaLookup, compileQueryPlan, parseQueryIntent, queryIntentSchema, validBounds } from './query-plan.js';
import { endpointOrder as overpassEndpoints, overpassServers, requestOverpass as sendOverpass, serverName } from './overpass.js';
import { changeLabels, changeOrder, compareResults, describeComparison, formatDay, historyTimestamp, presentElements, withHistoryDate } from './time-machine.js';
import { buildShareHash, legacyBasemap, parseShareHash, shareablePlan } from './share-link.js';
import { appendClueRanking, readClueRanking } from './clue-ranking.js';
import { locateErrorMessage, zoomForAccuracy } from './locate.js';
import { createClueEditor, describeClueFeature } from './clue-editor.js';
import { addHistoryEntry, canPin, clearUnpinned, filterHistory, groupHistory, historyEntryKey, historyStorageKey, legacyHistoryKey, loadHistory, relativeTime, removeHistoryEntry, serializeHistory, setHistoryPin } from './query-history.js';
import { turboUrl } from './turbo-link.js';
import { coordinateText, moreMapLinks, placeLinks } from './place-links.js';
import { createCoordinateHud } from './coordinate-hud.js';
import { createGotoBox } from './goto-box.js';
import { createCaseBoard } from './case-panel.js';
import { createPhotoInput, isPhotoFile, unreadableNote } from './photo-input.js';
import { guardFileDrops } from './drop-guard.js';
import { createPhotoConsole } from './photo-console-view.js';
import { describeLocation, describeTaken } from './photo-metadata.js';
import { isOsmRecord, resultsToCsv } from './csv-export.js';
import { resultsToGpx, resultsToKml } from './kml-gpx-export.js';
import { createSightTool } from './sight.js';
import { createSunTool } from './sun-tool.js';
import { createMeasureTool } from './measure-tool.js';
import { createReachTool } from './reach-tool.js';
import { createSkylineTool } from './skyline-tool.js';
import { createRangeRingsTool } from './range-rings-tool.js';
import { createOverlayTool } from './overlay-tool.js';
import { createCodeEditor } from './code-editor.js';
import { overpassErrorLine } from './code-syntax.js';
import { createResultFilter, parseResultFilter } from './result-filter.js';
import { ariaSort, focusAfterRender, nextSort, pageForKey, shownSummary, sortRows } from './table-sort.js';
import { anySignal } from './signals.js';
import { readGenerateResponse, readPhotoResponse } from './api-response.js';
import { emptyState, searchesMapView } from './empty-state.js';
import { createCommandPalette } from './command-palette.js';
import { createThemePicker, preferredBasemap, readSavedTheme } from './theme.js';
import { applyMapToolTheme } from './map-tool-colors.js';
import { home, isNearHome } from './home.js';
import { createCinematicCamera } from './cinematic-camera.js';
import { imageryHistory, loadReleases, releaseForDay, tileFor, waybackAttribution } from './wayback.js';
import { compileWorldQuery } from './world-search.js';
import { describeWorldRun, readWorldReply } from './world-client.js';
import { createFireOverlay } from './fire-overlay.js';
import { createRadarSweep } from './radar-sweep.js';
import { createCompareTool } from './compare-tool.js';
import { gibsAttribution, gibsDay, gibsLayer, gibsLayers, gibsTileUrl, latestDay } from './gibs.js';
import { createResultsHeat } from './heat-layer.js';
import { createMarkerClusters } from './marker-clusters.js';
import { createMinimap } from './minimap-view.js';
import { createTerrain3d } from './terrain-3d.js';
import { createTimeline } from './timeline-scrubber.js';
import { createPinLayer } from './pin-layer.js';
import { setPinPalette } from './pin-style.js';
import { createDisclosureMenu, createMapToolsMenu, linkMenu } from './map-tools-menu.js';
import { createNetworkTracer } from './network-trace-layer.js';
import { createWikidataLoader, wikidataId } from './wikidata.js';

const byId = id => document.getElementById(id);
const query = byId('query-text');
const codeEditor = createCodeEditor({ textarea: query, highlight: byId('highlight'), gutter: byId('line-numbers') });
const prompt = byId('prompt');
const run = byId('run');
const generate = byId('generate');
const mapElement = byId('map');
const mapPanel = mapElement.parentElement;
const pageSize = 5;
const servers = overpassServers;

let payload = null;
let features = [];
let elements = [];
// Keeps each result's folded text between keystrokes in the filter box.
const resultMatches = createResultFilter({ name: featureName, tag: mainTag });
let clueScores = new Map();
let changeMarks = new Map();
let comparisonDay = '';
// The description the shown results were searched with, which names the KML folder and GPX file.
let resultsTitle = '';
let selected = null;
let page = 0;
let sortState = null;
let controller = null;
let aiMode = 'Templates';
let toastTimer;
let serverChoice = 'auto';
// The street basemap starts in the tone of the saved color theme (light tiles for a light theme).
let basemap = preferredBasemap(readSavedTheme(), 'dark');
let vectorMap;
let vectorLoadTimer;
let useRasterStreets = false;
let generatedPlan = null;
let viewScoped = true;
let clueMode = false;
// Whole world clue search runs on QLever instead of Overpass and ignores the map view.
let worldScope = false;
const worldSearch = () => clueMode && worldScope;
let regularDraft;
let clueDescription = '';
const resolvedAreas = new Map();
let waybackReleases = null;
let waybackLoading = null;
let waybackLayer = null;
let waybackChoice = 'auto';
let gibsTiles = null;
const imageryHistories = new Map();
const wikidata = createWikidataLoader();
const layers = new Map();
const clueEditor = createClueEditor(byId('clue-panel'), updateCluePreview);
const photoConsole = createPhotoConsole();
const photoInput = createPhotoInput(byId('photo-input'), photoChanged, (content, error) => showMessage('generate-message', content ?? '', error));
const photoNeedsKey = 'Photo analysis needs an OpenAI API key. Add OPENAI_API_KEY to .env and restart the server, or describe the photo in text.';
let regionGuess = null;
// The time machine setting before a photo's capture date filled it, kept so removing the photo restores it.
let photoTimeMachine = null;

const map = L.map(mapElement, { zoomControl: false, minZoom: 2, maxZoom: 19 }).setView(home.center, home.zoom);
map.attributionControl.setPrefix(false);
const osmAttribution = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>';
const openFreeMapAttribution = '<a href="https://openfreemap.org/">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/">OpenMapTiles</a> ' + osmAttribution;
const raster = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: osmAttribution,
  referrerPolicy: 'strict-origin-when-cross-origin'
});
const overlay = L.featureGroup().addTo(map);
const photoPinLayer = L.layerGroup().addTo(map);
L.control.scale({ position: 'bottomright', imperial: false }).addTo(map);
const coordinateHud = createCoordinateHud({ map, element: byId('coord-hud'), onPinChange: () => caseBoard?.refreshMarked() });
// Saved pins with notes, kept in this browser across searches.
const caseBoard = createCaseBoard({ map, root: byId('case-board'), markedPoint: () => coordinateHud?.getPin() ?? null, notify: content => toast(content) });
// Far jumps the app makes (results, fit, photo regions, your location) fly there; see cinematic-camera.js.
const camera = createCinematicCamera({ map, panel: mapPanel, toggle: byId('cinema-toggle') });
// The Go to box marks its point with the coordinate display's right-click mark when the display is there.
createGotoBox({ map, toggle: byId('goto-toggle'), box: byId('goto-box'), mark: coordinateHud?.setPin, notify: content => toast(content) });
const historyMode = byId('history-mode');
const historyDate = byId('history-date');
const sight = createSightTool({ map, toggle: byId('sight-toggle'), panel: byId('sight-panel'), onChange: sightChanged });
// One map tool at a time (sun, measure, line of sight, range rings, skyline panorama), since they all place points with map clicks.
const sun = createSunTool({ map, toggle: byId('sun-toggle'), panel: byId('sun-panel'), photo: () => photoInput.get()?.metadata, onActivate: () => { sight.close(); measure.setActive(false); rangeRings.close(); skyline.close(); } });
byId('sight-toggle').addEventListener('click', () => {
  if (sight.active) sun.close();
});
// One map tool at a time: opening either the measure tool or line of sight closes the other.
const measure = createMeasureTool({ map, toggle: byId('measure-toggle'), panel: byId('measure-panel'), onActivate: () => { sight.setActive(false); sun.close(); rangeRings.close(); skyline.close(); }, notify: content => toast(content) });
byId('sight-toggle').addEventListener('click', () => {
  if (sight.active) {
    measure.setActive(false);
    skyline.close();
  }
});
// The 360° horizon from a viewpoint, with named peaks from Overpass; see skyline.js.
const skyline = createSkylineTool({
  map, toggle: byId('skyline-toggle'), panel: byId('skyline-panel'), strip: byId('skyline-strip'), container: mapPanel,
  onActivate: () => { sight.close(); sun.close(); measure.setActive(false); },
  fly: (point, label) => camera.moveTo({ center: [point.lat, point.lon], zoom: Math.max(map.getZoom(), 13) }, { label }),
  markedPoint: () => coordinateHud?.getPin() ?? null,
  selectedPoint: () => {
    const item = selectedItem();
    return item ? resultPoint(item) : null;
  },
  photo: () => photoInput.get(),
  timeMachineDay: () => timeMachineDay(),
  request: (text, { signal, bounds, onNote }) => sendOverpass(text, overpassEndpoints({ choice: serverChoice, bounds }), {
    signal,
    onFallback: next => onNote(`Trying another Overpass server (${serverName(next)}) for peak names…`),
    onRetry: (delay, urls) => onNote(`Overpass ${urls.length > 1 ? 'servers are' : 'server is'} busy. Trying again in ${Math.round(delay / 1000)} seconds…`)
  })
});
// Range rings start on the coordinate display's marked point, or the map center when nothing is marked.
const rangeRings = createRangeRingsTool({ map, toggle: byId('range-toggle'), panel: byId('range-panel'), markedPoint: () => coordinateHud?.getPin() ?? null, onActivate: () => { sight.setActive(false); sun.close(); measure.setActive(false); }, notify: content => toast(content) });
byId('sight-toggle').addEventListener('click', () => {
  if (sight.active) rangeRings.close();
});
// The travel-time area shares the map's tool panel spot, so it and the point tools close each other. While its
// "Search inside" box is ticked, Run query keeps map-view searches inside the area (see runQuery).
const reach = createReachTool({ map, toggle: byId('reach-toggle'), panel: byId('reach-panel'), markedPoint: () => coordinateHud?.getPin() ?? null, onActivate: () => { sight.setActive(false); sun.close(); measure.setActive(false); }, onLimitChange: showReachNote, notify: content => toast(content) });
// Overlay files draws GeoJSON, KML and GPX files over the map. Its panel takes the same spot as the point
// tools, so it closes them when it opens and they close it.
const overlayFiles = createOverlayTool({
  map, toggle: byId('overlay-toggle'), panel: byId('overlay-panel'), dropZone: mapPanel,
  onActivate: () => { sight.setActive(false); sun.close(); measure.setActive(false); },
  notify: content => toast(content)
});
for (const id of ['sight-toggle', 'sun-toggle', 'measure-toggle']) {
  byId(id).addEventListener('click', () => {
    if (byId(id).getAttribute('aria-pressed') === 'true') {
      reach.close();
      overlayFiles.close();
    }
  });
}

function showReachNote(area) {
  const note = byId('run-area-note');
  note.textContent = area ? `Searching inside the ${area.label} area (map view searches only).` : '';
  note.hidden = !area;
  if (area) mapPanel.classList.remove('map-moved');
}
// Plays a radar sweep over the map while a query runs, then pings each result as it arrives.
const radar = createRadarSweep({ map, toggle: byId('radar-toggle'), points: () => presentElements(elements, changeMarks).map(coordinates).filter(Boolean), notify: toast });
const fireOverlay = createFireOverlay({ map, toggle: byId('fire-toggle'), bar: byId('fire-bar'), timeMachineDay: () => timeMachineDay(), formatDay });
// Compare draws two imagery layers in its own panes above the basemap, which it leaves untouched.
const compare = createCompareTool({
  map, toggle: byId('compare-toggle'), root: byId('compare'), panel: mapPanel, loadReleases: () => loadWayback(),
  timeMachineDay: () => timeMachineDay(), notify: content => toast(content)
});
const heat = createResultsHeat({ map, toggle: byId('heat-toggle'), points: () => presentElements(elements, changeMarks).map(coordinates).filter(Boolean), notify: toast });
const clusters = createMarkerClusters({ map, overlay, layers, toggle: byId('cluster-toggle'), scores: () => clueScores, changes: () => changeMarks, notify: toast });
const minimap = createMinimap({ map, element: byId('minimap'), points: () => presentElements(elements, changeMarks).map(coordinates).filter(Boolean) });
const terrain3d = createTerrain3d({ map, toggle: byId('terrain-3d-toggle'), container: mapPanel, features: () => features,
  basemap: () => ({ name: basemap, tiles: [waybackLayer, gibsTiles, raster].find(layer => layer && map.hasLayer(layer)) ?? null }) });
// The timeline along the bottom of the map sets the same time machine fields as the sidebar; it never runs a query.
const timeline = createTimeline({ root: byId('timeline'), toggle: byId('timeline-toggle'), mode: historyMode, date: historyDate, onChange: () => updateTimeMachine(), releases: () => waybackReleases, loadReleases: () => loadWayback(), formatDay });
const pins = createPinLayer({ map });
// Follows a power line, pipeline, railway or waterway from a result through ways that share nodes; see network-trace.js.
const tracer = createNetworkTracer({
  map, panel: byId('trace-panel'), notify: toast, fly: (target, options) => camera.moveTo(target, options),
  request: (text, { signal, bounds, onNote }) => sendOverpass(text, overpassEndpoints({ choice: serverChoice, bounds }), {
    signal,
    onFallback: next => onNote(`Trying another Overpass server (${serverName(next)})…`),
    onRetry: (delay, urls) => onNote(`Overpass ${urls.length > 1 ? 'servers are' : 'server is'} busy. Trying again in ${Math.round(delay / 1000)} seconds…`)
  })
});

function showBasemapStatus(message = '') {
  const status = byId('map-alert');
  status.textContent = message;
  status.hidden = !message;
}

function removeVectorBasemap() {
  clearTimeout(vectorLoadTimer);
  if (vectorMap) {
    map.removeLayer(vectorMap);
    vectorMap = null;
  }
}

function rasterFallback() {
  removeVectorBasemap();
  useRasterStreets = true;
  mapElement.classList.add('raster-base');
  raster.addTo(map);
}

raster.on('tileerror', () => {
  if (map.hasLayer(raster)) showBasemapStatus('Basemap temporarily unavailable');
});
raster.on('tileload', () => {
  if (map.hasLayer(raster)) showBasemapStatus();
});

function showStreetBasemap() {
  if (useRasterStreets) {
    mapElement.classList.add('raster-base');
    raster.addTo(map);
    return;
  }

  const style = 'https://tiles.openfreemap.org/styles/' + (basemap === 'light' ? 'positron' : 'dark');
  if (vectorMap) {
    vectorMap.getMaplibreMap().setStyle(style);
    return;
  }

  try {
    const context = document.createElement('canvas').getContext('webgl2');
    if (!context) throw new Error('WebGL 2 is unavailable');
    context.getExtension('WEBGL_lose_context')?.loseContext();
    vectorMap = L.maplibreGL({
      style,
      attributionControl: { customAttribution: openFreeMapAttribution },
      padding: 0.1
    }).addTo(map);
    const base = vectorMap.getMaplibreMap();
    vectorLoadTimer = setTimeout(() => {
      if (!base.loaded()) rasterFallback();
    }, 14000);
    base.once('load', () => {
      clearTimeout(vectorLoadTimer);
      showBasemapStatus();
    });
  } catch {
    rasterFallback();
  }
}

const isImagery = name => name === 'wayback' || name === 'daily';

function hideImagery() {
  if (waybackLayer) map.removeLayer(waybackLayer);
  waybackLayer = null;
  byId('wayback-bar').hidden = true;
  if (gibsTiles) map.removeLayer(gibsTiles);
  gibsTiles = null;
  byId('gibs-bar').hidden = true;
}

function setBasemap(next) {
  if (next === basemap) return;
  const fromImagery = isImagery(basemap);
  basemap = next;
  mapElement.classList.toggle('light', basemap === 'light');
  if (isImagery(basemap)) {
    removeVectorBasemap();
    map.removeLayer(raster);
    mapElement.classList.remove('raster-base');
    hideImagery();
    if (basemap === 'wayback') {
      showWayback();
    } else {
      byId('gibs-bar').hidden = false;
      showGibsDay();
    }
  } else {
    if (fromImagery) {
      hideImagery();
      showBasemapStatus('Loading basemap…');
    }
    showStreetBasemap();
  }
}

// Esri World Imagery Wayback. The release list loads the first time it is needed.
function loadWayback() {
  waybackLoading ??= loadReleases().then(releases => {
    waybackReleases = releases;
    const picker = byId('wayback-release');
    for (const item of releases) picker.append(new Option(formatDay(item.day), String(item.release)));
    picker.disabled = false;
    syncWaybackPicker();
    return releases;
  }, error => {
    waybackLoading = null;
    throw error;
  });
  return waybackLoading;
}

// Shows the release choice in the picker. A release from a shared link that is not in the list follows the time machine.
function syncWaybackPicker() {
  const picker = byId('wayback-release');
  picker.value = waybackReleases ? waybackChoice : 'auto';
  if (waybackReleases && picker.value !== waybackChoice) waybackChoice = picker.value = 'auto';
}

function timeMachineDay() {
  return historyMode.value !== 'now' && historyDate.value ? historyDate.value : null;
}

function currentWaybackRelease() {
  if (!waybackReleases) return null;
  if (waybackChoice === 'auto') return releaseForDay(waybackReleases, timeMachineDay());
  return waybackReleases.find(item => String(item.release) === waybackChoice) ?? waybackReleases[0];
}

async function showWayback() {
  byId('wayback-bar').hidden = false;
  if (!waybackReleases) showBasemapStatus('Loading Wayback imagery…');
  try {
    await loadWayback();
  } catch {
    if (basemap === 'wayback') showBasemapStatus('Wayback imagery list temporarily unavailable');
    return;
  }
  showWaybackRelease();
}

// Shows the chosen release, or with "Follow time machine" the newest release on or before the time machine
// date (the newest release when the time machine is off).
function showWaybackRelease() {
  const release = currentWaybackRelease();
  if (!release) return;
  const follow = byId('wayback-release').options[0];
  follow.textContent = `Follow time machine · ${formatDay(release.day)}`;
  if (basemap !== 'wayback' || waybackLayer?.options.release === release.release) return;
  if (waybackLayer) map.removeLayer(waybackLayer);
  waybackLayer = L.tileLayer(release.tileUrl, {
    className: 'atlas-satellite-tiles',
    maxZoom: 19,
    release: release.release,
    attribution: `${waybackAttribution} (${release.day} release)`
  });
  waybackLayer.on('tileerror', () => showBasemapStatus('Wayback imagery temporarily unavailable'));
  waybackLayer.on('tileload', () => showBasemapStatus());
  showBasemapStatus(`Loading imagery released ${formatDay(release.day)}…`);
  waybackLayer.addTo(map);
}

function showWaybackAt(release) {
  // A release picked from a popup shows as the basemap, which Compare would cover.
  compare.close();
  waybackChoice = String(release);
  byId('wayback-release').value = waybackChoice;
  if (basemap === 'wayback') showWaybackRelease();
  else selectBasemap('wayback');
}

// NASA GIBS daily imagery. With "Follow time machine" it shows the time machine date, or yesterday when the
// time machine is off; otherwise the picked day. Days are kept between the layer's first day and yesterday.
const gibsLayerPicker = byId('gibs-layer');
const gibsDateInput = byId('gibs-date');
const gibsFollow = byId('gibs-follow');
for (const layer of gibsLayers) gibsLayerPicker.append(new Option(layer.label, layer.id));

function showGibsDay() {
  const layer = gibsLayer(gibsLayerPicker.value);
  const { day, clamped } = gibsDay(layer, { follow: gibsFollow.checked, timeMachineDay: timeMachineDay(), pickedDay: gibsDateInput.value });
  gibsDateInput.min = layer.start;
  gibsDateInput.max = latestDay();
  gibsDateInput.value = day;
  gibsDateInput.title = clamped === 'start' ? `${layer.label} imagery starts on ${formatDay(layer.start)}`
    : clamped === 'end' ? 'The newest complete day is yesterday (UTC)' : '';
  if (basemap !== 'daily') return;
  const url = gibsTileUrl(layer, day);
  if (gibsTiles?.options.gibsUrl === url) return;
  if (gibsTiles) map.removeLayer(gibsTiles);
  gibsTiles = L.tileLayer(url, {
    className: 'atlas-satellite-tiles',
    maxNativeZoom: layer.maxNativeZoom,
    maxZoom: 19,
    gibsUrl: url,
    attribution: `${gibsAttribution} (${layer.label}, ${day})`
  });
  gibsTiles.on('tileerror', () => showBasemapStatus('NASA daily imagery temporarily unavailable'));
  gibsTiles.on('tileload', () => showBasemapStatus());
  showBasemapStatus(`Loading ${layer.label} imagery for ${formatDay(day)}…`);
  gibsTiles.addTo(map);
}

mapElement.classList.toggle('light', basemap === 'light');
showStreetBasemap();

function showMessage(id, content = '', error = false) {
  const node = byId(id);
  node.classList.toggle('error', error);
  node.hidden = !content;
  node.textContent = content;
}

function toast(content) {
  const node = byId('toast');
  clearTimeout(toastTimer);
  node.textContent = content;
  node.hidden = false;
  toastTimer = setTimeout(() => { node.hidden = true; }, 2600);
}

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content != null) node.textContent = content;
  return node;
}

// The editor module redraws highlighting, line numbers and bracket marks on the next frame.
function updateEditor() {
  codeEditor.refresh();
}

// Recompiling for a moved map keeps the last run's message, which still describes the results on screen.
function setQuery(value, plan = null, { keepRunMessage = false } = {}) {
  generatedPlan = plan;
  query.value = value;
  query.scrollTo(0, 0);
  updateEditor();
  if (!keepRunMessage) showMessage('run-message');
}

function setExample(key) {
  const example = examples[key];
  prompt.value = example.prompt;
  setQuery(example.query);
  showMessage('generate-message');
}

function setClueMode(enabled) {
  if (clueMode === enabled) return;
  if (enabled) {
    regularDraft = { source: query.value, generated: generatedPlan, description: prompt.value };
    prompt.value = clueDescription;
  } else {
    clueDescription = prompt.value;
    prompt.value = regularDraft.description;
  }
  clueMode = enabled;
  query.readOnly = enabled;
  byId('clue-panel').hidden = !enabled;
  byId('examples-heading').closest('section').hidden = enabled;
  byId('mode-query').setAttribute('aria-pressed', String(!enabled));
  byId('mode-clues').setAttribute('aria-pressed', String(enabled));
  byId('photo-input').hidden = !enabled;
  updateComposer();
  showMessage('generate-message');
  updateScopeUi();
  if (enabled) updateCluePreview(false);
  else setQuery(regularDraft.source, regularDraft.generated);
}

// Shows which engine a clue search uses. Whole world has no map view, no history, and no Overpass
// Turbo link, since the editor then holds SPARQL rather than Overpass QL. Its share link carries the clues.
function updateScopeUi() {
  const world = worldSearch();
  byId('scope-view').setAttribute('aria-pressed', String(!worldScope));
  byId('scope-world').setAttribute('aria-pressed', String(worldScope));
  byId('world-note').hidden = !worldScope;
  byId('query-language').textContent = world ? 'SPARQL · QLever' : 'Overpass QL';
  query.setAttribute('aria-label', world ? 'SPARQL query for QLever' : 'Overpass query');
  codeEditor.setLanguage(world ? 'sparql' : 'overpass');
  byId('scope-view-text').hidden = world;
  byId('scope-world-text').hidden = !world;
  byId('time-machine').classList.toggle('is-locked', world);
  byId('time-machine').title = world ? 'QLever has only current OpenStreetMap data, so the time machine is off for Whole world search.' : '';
  historyMode.disabled = world || controller != null;
  historyDate.disabled = world || controller != null;
  byId('open-turbo').disabled = world;
  if (world) mapPanel.classList.remove('map-moved');
}

function setWorldScope(enabled) {
  if (worldScope === enabled || controller) return;
  worldScope = enabled;
  updateScopeUi();
  updateCluePreview();
  showMessage('run-message', enabled ? 'Run query searches the whole world on QLever.' : '');
}

function updateComposer() {
  const photo = clueMode && photoInput.get();
  prompt.placeholder = photo ? 'Optional notes, such as the year or a likely country' :
    clueMode ? 'A church near a roundabout and a river…' : 'Describe what to find on the map';
  byId('prompt-label').textContent = photo ? 'Notes about the photo' : 'Describe what to find on the map';
  byId('generate-label').textContent = photo ? 'Analyze photo' : clueMode ? 'Interpret clues' : 'Generate query';
}

function photoChanged(photo) {
  updateComposer();
  photoConsole.reset();
  sun.photoChanged();
  const metadata = photo?.metadata ?? null;
  const dated = applyPhotoDate(metadata?.taken);
  showPhotoMetadata(metadata);
  if (!photo) {
    showMessage('generate-message');
    return;
  }
  const { location, taken } = metadata ?? {};
  const notes = [];
  if (location) {
    showPhotoLocation(location);
    notes.push('The photo’s GPS position is pinned on the map, so you may not need Analyze photo, which sends the photo to OpenAI.');
  }
  if (dated) notes.push(`Time machine set to ${formatDay(taken.day)}, the day it was taken.`);
  else if (taken && !taken.inHistory) notes.push('It was taken before OpenStreetMap history starts on Sep 13, 2012, so the time machine is unchanged.');
  if (!location && !taken) {
    notes.push(photo.metadataRead === false
      ? 'Atlas Query reads a photo’s GPS position and capture time only from JPEG and HEIC files, so this file’s own metadata isn’t read.'
      : 'This photo has no GPS position or capture time. Photos saved from social media usually have them removed.');
  }
  let error = false;
  if (!photo.dataUrl) {
    notes.push(unreadableNote(photo));
    error = !location;
  } else if (aiMode !== 'OpenAI') {
    if (!location) {
      notes.push(photoNeedsKey);
      error = true;
    }
  } else if (!location) {
    notes.push('Add optional notes, then select Analyze photo.');
  }
  showMessage('generate-message', notes.join(' '), error);
}

function showPhotoMetadata(metadata) {
  const { location, taken } = metadata ?? {};
  byId('photo-meta').hidden = !location && !taken;
  byId('photo-meta-place').hidden = !location;
  byId('photo-meta-place-text').textContent = describeLocation(location);
  byId('photo-meta-taken').hidden = !taken;
  byId('photo-meta-taken-text').textContent = describeTaken(taken, formatDay);
  byId('photo-meta-show').hidden = !location;
  byId('photo-meta-imagery').hidden = !taken;
  photoPinLayer.clearLayers();
  if (!location) return;
  const latlng = L.latLng(location.latitude, location.longitude);
  if (location.accuracy) {
    L.circle(latlng, { radius: location.accuracy, color: '#ffc857', weight: 1, fillOpacity: .08, interactive: false }).addTo(photoPinLayer);
  }
  L.circleMarker(latlng, { radius: 7, color: '#0f1419', weight: 2, fillColor: '#ffc857', fillOpacity: 1 })
    .bindTooltip(`Photo GPS position · ${coordinateText(location.latitude, location.longitude)}`)
    .addTo(photoPinLayer);
}

function showPhotoLocation(location) {
  const radius = Math.max(150, (location.accuracy ?? 0) * 3);
  camera.moveTo({ bounds: L.latLng(location.latitude, location.longitude).toBounds(radius * 2), maxZoom: 17 }, { label: 'Photo GPS position' });
}

// Fills the time machine with a photo's capture day, turning it on as of that day if it was off. Removing
// or replacing the photo restores the earlier setting, unless it was changed by hand since.
function applyPhotoDate(taken) {
  if (photoTimeMachine) {
    const { mode, day, setMode, setDay } = photoTimeMachine;
    photoTimeMachine = null;
    if (!controller && historyMode.value === setMode && historyDate.value === setDay) {
      historyMode.value = mode;
      historyDate.value = day;
      updateTimeMachine();
    }
  }
  if (!taken?.inHistory || controller) return false;
  // A photo whose own day the viewer hasn't reached yet shows today's map, so the time machine stays as it is.
  try {
    historyTimestamp(taken.day);
  } catch {
    return false;
  }
  const setMode = historyMode.value === 'now' ? 'asof' : historyMode.value;
  photoTimeMachine = { mode: historyMode.value, day: historyDate.value, setMode, setDay: taken.day };
  historyMode.value = setMode;
  historyDate.value = taken.day;
  updateTimeMachine();
  return true;
}

async function showPhotoImagery() {
  const taken = photoInput.get()?.metadata?.taken;
  if (!taken) return;
  try {
    await loadWayback();
  } catch {
    toast('Wayback imagery list temporarily unavailable');
    return;
  }
  if (timeMachineDay() === taken.day) {
    waybackChoice = 'auto';
    byId('wayback-release').value = 'auto';
    if (basemap === 'wayback') showWaybackRelease();
    else selectBasemap('wayback');
  } else {
    const target = releaseForDay(waybackReleases, taken.day);
    if (!target) return;
    showWaybackAt(target.release);
  }
  const release = currentWaybackRelease();
  toast(release.day > taken.day
    ? `The oldest Wayback imagery was released ${formatDay(release.day)}, after the photo was taken.`
    : `Showing Esri imagery released ${formatDay(release.day)}, the newest release on or before the photo.`);
}

function showLocation({ latitude, longitude, radius_km: radius, place }) {
  camera.moveTo({ bounds: L.latLng(latitude, longitude).toBounds(radius * 2000), maxZoom: 15 }, { label: place });
}

function showRegion(analysis) {
  regionGuess = analysis?.region ?? null;
  photoConsole.showResult(analysis, location => {
    showLocation(location);
    showMessage('generate-message', `Map moved to ${location.place}. The search uses the map view.`);
  });
}

async function analyzePhoto() {
  if (controller) return;
  if (aiMode !== 'OpenAI') {
    showMessage('generate-message', photoNeedsKey, true);
    return;
  }
  const photo = photoInput.get();
  if (!photo.dataUrl) {
    showMessage('generate-message', `${unreadableNote(photo)} Then add it again.`, true);
    return;
  }
  const notes = prompt.value.trim();
  const current = () => clueMode && photoInput.get() === photo && prompt.value.trim() === notes;
  generate.disabled = true;
  showMessage('generate-message');
  photoConsole.start(photo.metadata);
  try {
    const response = await fetch('/api/photo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: photo.dataUrl, notes }),
      signal: AbortSignal.timeout(65000)
    });
    const analysis = await readPhotoResponse(response);
    if (!current()) return;
    photoConsole.response();
    if (analysis.status !== 'analyzed') {
      photoConsole.fail('No estimate for this photo', analysis.message);
      return;
    }
    clueEditor.load(analysis.plan);
    showRegion(analysis);
    if (analysis.region) showLocation(analysis.region);
    updateCluePreview();
    photoConsole.plotted();
    const found = analysis.plan.targets.length > 0;
    const broad = analysis.region?.radius_km > 50 ? ' The estimate is broad, so zoom in to the likeliest part before running.' : '';
    showMessage('generate-message', !analysis.region && !found
      ? 'The photo did not show enough to estimate a region or a mapped landmark. Enter the clues by hand.'
      : !found ? `Region estimated. Choose a candidate feature and add clues before running.${broad}`
        : !analysis.region ? 'No region estimate. Move the map to the area to search, then review the clues.'
          : `The map shows the estimated region. Review the candidate and clues before running.${broad}`, !analysis.region && !found);
  } catch (error) {
    if (!current()) return;
    photoConsole.fail(error.name === 'TimeoutError' ? 'Analysis timed out' : 'Analysis failed',
      error.name === 'TimeoutError' ? 'Photo analysis timed out. Try again.' : error.message);
  } finally {
    if (!current()) photoConsole.reset();
    if (!current() && clueMode) showMessage('generate-message', 'Analyze again to use the updated photo or notes.');
    generate.disabled = false;
  }
}

function cachedArea(plan) {
  return plan.scope === 'viewport' ? null : resolvedAreas.get(plan.place?.trim().toLowerCase()) ?? null;
}

function updateCluePreview(report = true, keepRunMessage = false) {
  if (!clueMode) return;
  const options = { keepRunMessage };
  try {
    const plan = clueEditor.read();
    if (worldScope) {
      setQuery(compileWorldQuery(plan).query, { plan, area: null, clue: true, world: true }, options);
      showMessage('clue-message');
      return;
    }
    const area = cachedArea(plan);
    if (plan.scope !== 'viewport' && !area) {
      setQuery('', null, options);
      showMessage('clue-message', `The boundary for ${plan.place} will be looked up when you run the search.`);
      return;
    }
    const { query: source } = compileQueryPlan(plan, viewport(), area);
    setQuery(source, { plan, area, clue: true }, options);
    showMessage('clue-message');
  } catch (error) {
    setQuery('', null, options);
    showMessage('clue-message', report ? error.message : '', true);
  }
}

function setMode(mode) {
  aiMode = mode;
  byId('ai-mode').textContent = mode;
}

async function getCloudMode() {
  const response = await fetch('/api/status', { signal: AbortSignal.timeout(4000) });
  if (response.ok && (await response.json()).cloud) setMode('OpenAI');
}

const nanoOptions = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }]
};

async function initializeAssistant() {
  if (globalThis.LanguageModel) {
    try {
      const available = await LanguageModel.availability(nanoOptions);
      if (available !== 'unavailable') setMode('On-device AI');
    } catch {
      // Templates are available even when the browser model is disabled.
    }
  }
  await getCloudMode().catch(() => {});
}

async function interpretSearch(description, source, hasTemplate) {
  if (source === 'OpenAI') {
    const response = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: description }),
      signal: AbortSignal.timeout(25000)
    });
    return readGenerateResponse(response);
  }

  const signal = AbortSignal.timeout(hasTemplate ? 8000 : 35000);
  const session = await LanguageModel.create({
    ...nanoOptions,
    signal,
    initialPrompts: [{ role: 'system', content: aiInstructions }],
    monitor(monitor) {
      monitor.addEventListener('downloadprogress', () => {
        showMessage('generate-message', 'Downloading the browser’s AI model…');
      });
    }
  });
  try {
    return parseQueryIntent(await session.prompt(description, {
      responseConstraint: queryIntentSchema, omitResponseConstraintInput: true, signal
    }));
  } finally {
    session.destroy();
  }
}

async function resolveArea(place, signal = AbortSignal.timeout(25000)) {
  const key = place.trim().toLowerCase();
  if (resolvedAreas.has(key)) return resolvedAreas.get(key);
  const lookup = compileAreaLookup(place);
  const endpoints = overpassEndpoints({ choice: serverChoice, bounds: viewport() });
  const result = await requestOverpass(lookup, endpoints, signal, 12000);
  if (result.remark) throw new Error('The boundary lookup did not complete. Try again or select a different Overpass server.');
  const matches = new Map(result.elements.flatMap(item => {
    const { minlat, minlon, maxlat, maxlon } = item.bounds || {};
    const bounds = [minlat, minlon, maxlat, maxlon];
    return item.type === 'relation' && Number.isSafeInteger(item.id) && item.id > 0 &&
      item.tags?.boundary === 'administrative' && validBounds(bounds)
      ? [[item.id, { id: item.id, name: item.tags.name || place, bounds }]] : [];
  }));
  if (!matches.size) throw new Error(`No exact administrative boundary matched “${place}” on the selected server. Add its jurisdiction or choose another server.`);
  if (matches.size !== 1) throw new Error(`More than one boundary matched “${place}”. Include its state or country after a comma.`);
  const area = matches.values().next().value;
  if (resolvedAreas.size >= 25) resolvedAreas.delete(resolvedAreas.keys().next().value);
  resolvedAreas.set(key, area);
  return area;
}

function fitArea([south, west, north, east]) {
  map.fitBounds([[south, west], [north, east < west ? east + 360 : east]], { maxZoom: 15 });
}

async function generateQuery() {
  if (clueMode && photoInput.get()) return analyzePhoto();
  if (clueMode && controller) return;
  const description = prompt.value.trim();
  if (!description) {
    showMessage('generate-message', 'Describe the features you want to find.', true);
    prompt.focus();
    return;
  }
  generate.disabled = true;
  const interpretingClues = clueMode;
  const current = () => clueMode === interpretingClues && prompt.value.trim() === description;
  const template = interpretingClues ? null : templateQuery(description);
  const source = aiMode;
  let intent;
  try {
    if (source !== 'Templates') {
      showMessage('generate-message', 'Interpreting your search…');
      intent = await interpretSearch(description, source, Boolean(template));
    }
    if (!current()) return;
    if (intent && intent.status !== 'query') {
      showMessage('generate-message', intent.message, true);
      return;
    }
    if (intent) {
      const { plan } = intent;
      if (interpretingClues) {
        clueEditor.load(plan);
        showRegion(null);
        updateCluePreview();
        showMessage('generate-message', 'Review the candidate and clues before running.');
        return;
      }
      if (plan.scope !== 'viewport') showMessage('generate-message', 'Looking up the administrative boundary…');
      const area = plan.scope === 'viewport' ? null : await resolveArea(plan.place);
      if (!current()) return;
      const compiled = compileQueryPlan(plan, viewport(), area);
      setQuery(compiled.query, { plan, area });
      if (plan.scope === 'area') fitArea(area.bounds);
      showMessage('generate-message', area ? `Query ready for ${area.name}. Review it, then run it.` : 'Query ready to review and run.');
    } else if (template) {
      setQuery(template);
      showMessage('generate-message', 'Template query ready to review and run.');
    } else {
      const message = interpretingClues
        ? 'Enter clues below or load the Church example. Text interpretation requires an AI provider.'
        : 'Describe a common mapped feature, select an example, or enter Overpass QL directly.';
      showMessage('generate-message', message, true);
    }
  } catch (error) {
    if (!current()) return;
    if (template && !intent) {
      setQuery(template);
      showMessage('generate-message', 'Template query ready to review and run.');
    } else {
      showMessage('generate-message', error.name === 'TimeoutError' ? 'The query assistant timed out. Try again.' : error.message, true);
    }
  } finally {
    if (!current() && clueMode === interpretingClues) showMessage('generate-message', 'Generate again to use the updated description.');
    generate.disabled = false;
  }
}

function openSharedQuery() {
  const shared = parseShareHash(location.hash);
  if (!shared) return false;
  if (clueMode && !shared.clues) setClueMode(false);
  if (shared.view) map.setView([shared.view.lat, shared.view.lng], shared.view.zoom);
  applySharedState(shared.state);
  if (shared.clues) {
    setClueMode(true);
    worldScope = shared.world;
    updateScopeUi();
    clueEditor.load(shared.clues);
    showRegion(null);
    prompt.value = '';
    updateCluePreview();
  } else {
    prompt.value = '';
    setQuery(shared.query);
  }
  showMessage('generate-message');
  showMessage('run-message', `Shared ${shared.clues ? 'clue search' : 'query'} loaded. Review it, then select Run query.`);
  return true;
}

// The view a share link carries besides the query and map position. See share-link.js.
function shareState() {
  return {
    basemap,
    wayback: waybackChoice,
    daily: { layer: gibsLayerPicker.value, day: gibsFollow.checked ? null : gibsDateInput.value },
    timeMachine: timeMachineDay() ? { mode: historyMode.value, day: historyDate.value } : null,
    fire: fireOverlay.state,
    heat: heat.on,
    pin: coordinateHud?.getPin() ?? null,
    world: worldSearch()
  };
}

// Restores a shared link's view. Older links have no state, and settings with bad values are left as they are.
function applySharedState(state) {
  if (!state) return;
  if (state.timeMachine !== undefined) {
    photoTimeMachine = null;
    historyMode.value = state.timeMachine?.mode ?? 'now';
    if (state.timeMachine) historyDate.value = state.timeMachine.day;
  }
  if (state.wayback !== undefined) {
    waybackChoice = String(state.wayback);
    syncWaybackPicker();
  }
  if (state.daily !== undefined) {
    gibsLayerPicker.value = state.daily?.layer ?? gibsLayers[0].id;
    gibsFollow.checked = !state.daily?.day;
    if (state.daily?.day) gibsDateInput.value = state.daily.day;
  }
  if (state.basemap) selectBasemap(state.basemap);
  updateTimeMachine();
  if (state.fire !== undefined) fireOverlay.restore(state.fire);
  if (state.heat !== undefined) heat.set(state.heat);
  if (state.pin !== undefined) coordinateHud?.setPin(state.pin);
}

function viewport() {
  const bounds = map.getBounds();
  const west = bounds.getWest();
  const east = bounds.getEast();
  if (east - west >= 360) return [bounds.getSouth(), -180, bounds.getNorth(), 180];
  return [
    bounds.getSouth(), L.Util.wrapNum(west, [-180, 180], true),
    bounds.getNorth(), L.Util.wrapNum(east, [-180, 180], true)
  ];
}

function updateRun(working) {
  showBusy(working);
  run.querySelector('use').setAttribute('href', working ? '#i-stop' : '#i-play');
  run.querySelector('span').textContent = working ? 'Cancel query' : 'Run query';
  run.querySelector('kbd').hidden = working;
  byId('mode-query').disabled = working;
  byId('mode-clues').disabled = working;
  byId('clue-fields').disabled = working;
  byId('scope-view').disabled = working;
  byId('scope-world').disabled = working;
  historyMode.disabled = working || worldSearch();
  historyDate.disabled = working || worldSearch();
}

// Marks the map and results as busy while a query runs, so a slow Overpass answer is visible away from the sidebar.
function showBusy(working) {
  const results = byId('results-heading').closest('.results');
  mapPanel.classList.toggle('is-loading', working);
  results.classList.toggle('is-loading', working);
  results.setAttribute('aria-busy', String(working));
  byId('results-busy').hidden = !working;
  radar.busy(working);
  renderRows();
}

function endpointOrder(bounds, history = false) {
  return overpassEndpoints({ choice: serverChoice, bounds, history });
}

function requestOverpass(expanded, endpoints, signal, serverTimeout = 30000) {
  return sendOverpass(expanded, endpoints, {
    signal,
    serverTimeout,
    onFallback: next => showMessage('run-message', `Trying another Overpass server (${serverName(next)})…`),
    onRetry: (delay, urls) => showMessage('run-message', `Overpass ${urls.length > 1 ? 'servers are' : 'server is'} busy. Trying ${urls.map(serverName).join(' and ')} again in ${Math.round(delay / 1000)} seconds…`)
  });
}

// Adds what to do next when the last server tried was down rather than the query being wrong.
function serverFaultHint(error) {
  if (!error.serverFault) return error.message;
  if (servers[serverChoice].url) return `${error.message} Try again later, or set Overpass server to Automatic so other servers can run it.`;
  return `${error.message} Try again in a few minutes.`;
}

function localDay(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function updateTimeMachine() {
  const on = historyMode.value !== 'now';
  historyDate.hidden = !on;
  byId('time-machine').classList.toggle('active', on);
  showWaybackRelease();
  fireOverlay.refresh();
  showGibsDay();
  timeline.refresh();
  showMessage('run-message', on && historyDate.value
    ? historyMode.value === 'asof'
      ? `Run query searches OpenStreetMap as it was on ${formatDay(historyDate.value)}.`
      : `Run query compares results on ${formatDay(historyDate.value)} with today.`
    : '');
}

// The time machine setting for the next run, or null for today's data.
function timeMachine() {
  if (historyMode.value === 'now') return null;
  return { mode: historyMode.value, day: historyDate.value, timestamp: historyTimestamp(historyDate.value) };
}

async function runQuery() {
  if (controller) {
    controller.abort();
    return;
  }
  if (worldSearch()) return runWorldQuery();
  let history;
  try {
    history = timeMachine();
  } catch (error) {
    showMessage('run-message', error.message, true);
    historyDate.focus();
    return;
  }
  let savedPlan = generatedPlan;
  // A ticked travel-time area replaces the map view: its outline goes where the query has ({{bbox}}).
  const reachArea = reach.limit();
  const bounds = reachArea ? reachArea.bounds : viewport();
  const description = prompt.value.trim();
  const cancel = new AbortController();
  const signal = anySignal([cancel.signal, AbortSignal.timeout(history?.mode === 'since' ? 110000 : 55000)]);
  controller = cancel;
  updateRun(true);
  codeEditor.setErrorLine(null);
  // Set once Overpass has answered, so a failure while showing the results is not reported as a network fault.
  let answered = false;
  try {
    if (clueMode) {
      const plan = clueEditor.read();
      let area = cachedArea(plan);
      if (plan.scope !== 'viewport' && !area) {
        showMessage('run-message', 'Looking up the administrative boundary…');
        area = await resolveArea(plan.place, anySignal([signal, AbortSignal.timeout(25000)]));
      }
      savedPlan = { plan, area, clue: true };
    }
    const compiled = savedPlan ? compileQueryPlan(savedPlan.plan, bounds, savedPlan.area) : null;
    radar.aim(compiled?.bounds);
    if (compiled && query.value !== compiled.query) setQuery(compiled.query, savedPlan);
    if (savedPlan?.clue && savedPlan.plan.scope === 'area') fitArea(savedPlan.area.bounds);
    const source = query.value;
    const prepared = prepareOverpassRequest(appendClueRanking(source, compiled?.ranking), bounds, { area: reachArea });
    const endpoints = endpointOrder(compiled?.bounds ?? (prepared.usesViewport ? bounds : null), Boolean(history));
    const pastQuery = history ? withHistoryDate(prepared.query, history.timestamp) : null;
    showMessage('clue-message');
    showMessage('run-message', history ? `Waiting for Overpass history from ${formatDay(history.day)}…` : 'Waiting for Overpass…');
    mapPanel.classList.remove('map-moved');
    let past = null;
    let response;
    if (history?.mode === 'since') {
      past = readClueRanking(await requestOverpass(pastQuery, endpoints, signal), compiled?.ranking).result;
      if (past.remark && !past.elements.length) throw new Error(`Overpass did not complete the search for ${formatDay(history.day)}. ${String(past.remark).slice(0, 300)}`);
      showMessage('run-message', 'Fetching today’s results to compare…');
      response = await requestOverpass(prepared.query, endpoints, signal);
    } else {
      response = await requestOverpass(pastQuery ?? prepared.query, endpoints, signal);
    }
    answered = true;
    const ranked = readClueRanking(response, compiled?.ranking);
    const { scores, unavailable } = ranked;
    let { result } = ranked;
    if (result.remark && !result.elements.length) throw new Error(`Overpass did not complete the query. ${String(result.remark).slice(0, 300)}`);
    const comparison = past ? compareResults(past, result, { limit: compiled?.limit }) : null;
    if (comparison) result = { ...result, elements: comparison.elements, remark: result.remark || past.remark };
    const atLimit = compiled?.limit && Math.max(ranked.result.elements.length, past?.elements.length ?? 0) >= compiled.limit;
    const resultLabel = result.remark ? 'Partial results' : atLimit ? 'Output limit reached' :
      history?.mode === 'asof' ? `As of ${formatDay(history.day)}` : comparison ? `Changes since ${formatDay(history.day)}` : 'Live data';
    comparisonDay = comparison ? history.day : '';
    viewScoped = !prepared.usesArea && searchesMapView({ planScope: savedPlan?.plan.scope, usesViewport: prepared.usesViewport });
    updateResults(result, resultLabel, scores, comparison?.changes);
    radar.found();
    if (!result.remark) {
      const time = Date.now();
      rememberQuery(savedPlan?.clue ? { time, generated: { plan: savedPlan.plan, clue: true } } :
        { source, description, time, generated: savedPlan });
    }
    const matchCount = countedFeatures(result);
    const historyMessage = comparison ? describeComparison(comparison, history.day) : '';
    const status = result.remark
      ? `Overpass returned partial results. ${String(result.remark).slice(0, 220)}`
      : atLimit ? `Output reached ${compiled.limit.toLocaleString()} features. Narrow the search or ask for a count.`
        : matchCount === 0 ? 'The query completed with zero mapped matches. Check the scope and filters.' : '';
    const rankingMessage = unavailable ? 'Clue fit is unavailable for some or all matches. Try a smaller search area.' : '';
    const reachMessage = !reachArea ? '' : prepared.usesArea ? `Searched inside the ${reachArea.label} area.`
      : 'This query does not use the map area, so the travel-time area did not limit it.';
    showMessage('run-message', [reachMessage, historyMessage, status, rankingMessage].filter(Boolean).join(' '), Boolean(result.remark));
  } catch (error) {
    const message = error.name === 'AbortError' ? 'Query canceled.' :
      error.name === 'TimeoutError' ? 'The request timed out. Try a smaller map area.' :
      answered && (error instanceof TypeError || error instanceof SyntaxError || error instanceof RangeError) ? `Overpass answered, but the results could not be shown. ${error.message}` :
      error instanceof TypeError || error instanceof SyntaxError ? 'Could not read a response from Overpass. Check your connection or try again.' : serverFaultHint(error);
    if (error.name !== 'AbortError') radar.fail();
    if (answered && error.name !== 'AbortError') console.error(error);
    showMessage('run-message', message, error.name !== 'AbortError');
    codeEditor.setErrorLine(overpassErrorLine(error.message, query.value));
  } finally {
    controller = null;
    updateRun(false);
  }
}

// Sends the clue plan to the app's server, which compiles it to SPARQL and runs it on QLever's planet index.
async function runWorldQuery() {
  let plan;
  try {
    plan = clueEditor.read();
    const { query: source } = compileWorldQuery(plan);
    if (query.value !== source) setQuery(source, { plan, area: null, clue: true, world: true });
  } catch (error) {
    showMessage('run-message', error.message, true);
    return;
  }
  const cancel = new AbortController();
  // The server allows QLever 50 seconds for the matches and 50 for their tags.
  const signal = anySignal([cancel.signal, AbortSignal.timeout(120000)]);
  controller = cancel;
  updateRun(true);
  try {
    showMessage('clue-message');
    showMessage('run-message', 'Searching the whole world on QLever… A broad search can take a minute.');
    mapPanel.classList.remove('map-moved');
    const response = await fetch('/api/world', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan }),
      signal
    });
    const reply = await readWorldReply(response);
    comparisonDay = '';
    viewScoped = false;
    updateResults({ generator: 'QLever osm-planet', elements: reply.elements }, reply.truncated ? 'Output limit reached' : 'Whole world · QLever', reply.scores);
    const bounds = overlay.getBounds();
    if (bounds.isValid()) map.fitBounds(bounds.pad(.12), { maxZoom: 16 });
    radar.found();
    mapPanel.classList.remove('map-moved');
    rememberQuery({ time: Date.now(), generated: { plan, clue: true, world: true } });
    const { message, error } = describeWorldRun(reply, countedFeatures({ elements: reply.elements }));
    showMessage('run-message', message, error);
  } catch (error) {
    const message = error.name === 'AbortError' ? 'Query canceled.' :
      error.name === 'TimeoutError' ? 'QLever didn’t answer in time. It may be busy or down. Map view search still works.' :
      error instanceof TypeError ? 'Could not reach Atlas Query’s server. Check your connection or try again.' : error.message;
    if (error.name !== 'AbortError') radar.fail();
    showMessage('run-message', message, error.name !== 'AbortError');
  } finally {
    controller = null;
    updateRun(false);
  }
}

function countedFeatures(result) {
  const count = result.elements.length === 1 && result.elements[0].type === 'count' ? result.elements[0].tags?.total : null;
  return count != null && /^\d+$/.test(String(count)) ? Number(count) : result.elements.length;
}

function keyFor(item) {
  return `${item.type}/${item.id}`;
}

function coordinates(item) {
  if (Number.isFinite(item.lat) && Number.isFinite(item.lon)) return [item.lat, item.lon];
  if (Number.isFinite(item.center?.lat) && Number.isFinite(item.center?.lon)) return [item.center.lat, item.center.lon];
  const layer = layers.get(keyFor(item));
  if (layer?.getLatLng) {
    const point = layer.getLatLng();
    return [point.lat, point.lng];
  }
  if (layer?.getBounds?.().isValid()) {
    const center = layer.getBounds().getCenter();
    return [center.lat, center.lng];
  }
  return null;
}

function featureName(item) {
  return item.tags?.name || item.tags?.['name:en'] || (item.id ? `Unnamed ${item.type}` : 'Count summary');
}

function mainTag(item) {
  const tags = item.tags || {};
  const key = ['amenity', 'leisure', 'highway', 'shop', 'tourism', 'railway', 'natural', 'landuse', 'building', 'route', 'boundary']
    .find(name => tags[name] != null) ?? Object.keys(tags).find(name => name !== 'name' && !name.startsWith('name:'));
  return key ? `${key}=${tags[key]}` : '—';
}

function popupFor(item, source, owner) {
  const container = element('div');
  container.append(element('h3', null, featureName(item)));
  const location = coordinates(item);
  if (location) {
    const [lat, lon] = location;
    const links = element('div', 'popup-links');
    for (const { label, title, href } of placeLinks(lat, lon)) {
      const link = element('a', 'popup-maps-link', label);
      link.href = href;
      link.title = title;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      links.append(link);
    }
    const text = coordinateText(lat, lon);
    const copy = element('button', 'popup-maps-link', 'Copy coordinates');
    copy.type = 'button';
    copy.title = `Copy ${text}`;
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        toast(`Copied ${text}`);
      } catch {
        toast(`Coordinates: ${text}`);
      }
    });
    links.append(copy);
    if (caseBoard) links.append(caseBoard.popupButton({ name: featureName(item), lat, lon, osm: { type: item.type, id: item.id }, tag: mainTag(item) }));
    if (tracer.canTrace(item)) links.append(tracer.popupButton(item, location));
    // A quieter line of other imagery services, so the main buttons stay few.
    const more = element('p', 'popup-more-maps', 'More imagery:');
    for (const { label, title, href } of moreMapLinks(lat, lon)) {
      const link = element('a', null, label);
      link.href = href;
      link.title = title;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      more.append(' ', link);
    }
    container.append(links, more, imageryHistorySection(lat, lon, owner));
  }
  const inView = location ? sight.visibility({ lat: location[0], lon: location[1] }) : null;
  if (inView != null) container.append(element('p', 'popup-sight', inView ? 'In view from the observer' : `Hidden from the observer by ${sight.blockedBy}`));
  const change = changeMarks.get(keyFor(item));
  if (change) container.append(element('p', `popup-change change-${change}`, changeNote(change)));
  const facts = wikidataSection(item.tags?.wikidata, source, owner);
  if (facts) container.append(facts);
  const tags = element('dl');
  for (const [key, value] of Object.entries(item.tags || {}).slice(0, 30)) {
    tags.append(element('dt', null, key), element('dd', null, value));
  }
  container.append(tags);
  if (/^(node|way|relation)$/.test(item.type) && Number.isInteger(item.id) && item.id > 0) {
    const link = element('a', null, `View OSM ${item.type} ${item.id}`);
    link.href = `https://www.openstreetmap.org/${item.type}/${item.id}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    container.append(link);
  }
  return container;
}

// The results bar's Trace button (and its palette action) follows the network from the selected result.
function selectedItem() {
  return selected ? elements.find(entry => keyFor(entry) === selected) ?? null : null;
}

function updateTraceButton() {
  byId('trace-selected').disabled = !tracer.canTrace(selectedItem());
}

function changeNote(change) {
  const day = formatDay(comparisonDay);
  if (change === 'added') return `New since ${day}, or did not match the search then.`;
  if (change === 'removed') return `Shown as it was on ${day}. It is gone now or no longer matches the search.`;
  if (change === 'changed') return `Tags or shape changed since ${day}. Shown as it is now.`;
  return `The same as on ${day}.`;
}

function selectResult(key, move) {
  selected = key;
  pins.select(key);
  updateTraceButton();
  // A result picked on the map turns the table to the page that holds its row, unless the filter hides it.
  const holding = pageForKey(shownRows(), key, keyFor, pageSize, page);
  if (holding != null) page = holding;
  renderRows();
  revealSelectedRow();
  const layer = layers.get(key);
  if (move && layer) {
    if (clusters.reveal(key)) return;
    const center = layer.getLatLng ? layer.getLatLng() : layer.getBounds().getCenter();
    const item = elements.find(entry => keyFor(entry) === key);
    // A far flight opens the popup once it lands, since a popup's own pan would fight the flight.
    const moved = map.getBounds().pad(-0.1).contains(center) ? Promise.resolve(true) : camera.moveTo({ center }, { label: item ? featureName(item) : '' });
    moved.then(arrived => arrived && selected === key && layer.openPopup());
  }
}

function updateResults(next, label, scores = new Map(), changes = new Map()) {
  payload = next;
  clueScores = scores;
  changeMarks = changes;
  resultsTitle = prompt.value.trim();
  elements = [...new Map(payload.elements.map((item, index) => [
    item.id == null ? `summary-${index}` : keyFor(item), item
  ])).values()];
  if (scores.size) elements.sort((a, b) => (scores.get(keyFor(b)) ?? -1) - (scores.get(keyFor(a)) ?? -1));
  if (changes.size) elements.sort((a, b) => (changeOrder[changes.get(keyFor(a))] ?? 4) - (changeOrder[changes.get(keyFor(b))] ?? 4));
  byId('clue-score-heading').hidden = scores.size === 0;
  byId('change-heading').hidden = changes.size === 0;
  const index = new Map(elements.filter(item => item.id != null).map(item => [keyFor(item), item]));
  const converted = osmtogeojson(next, { flatProperties: false });
  features = converted.features.filter(feature => index.has(feature.id));
  const available = new Set(features.map(feature => feature.id));
  for (const [key, item] of index) {
    if (available.has(key)) continue;
    const center = item.center;
    if (!Number.isFinite(center?.lat) || !Number.isFinite(center?.lon)) continue;
    features.push({
      type: 'Feature',
      id: key,
      properties: { type: item.type, id: item.id, tags: item.tags ?? {}, geometryFallback: 'center' },
      geometry: { type: 'Point', coordinates: [center.lon, center.lat] }
    });
  }
  overlay.clearLayers();
  layers.clear();
  pins.clear();
  selected = null;
  updateTraceButton();
  page = 0;
  sortState = null;
  byId('filter-results').value = '';
  for (const feature of features) {
    const original = index.get(feature.id);
    const change = changes.get(feature.id);
    if (change) feature.properties.change = change;
    const look = { change, score: scores.get(feature.id), ranked: scores.size > 0 };
    const layer = L.geoJSON(feature, {
      style: pins.shapeStyle(look),
      pointToLayer: (_, latlng) => L.circleMarker(latlng, pins.hitStyle)
    });
    const children = layer.getLayers();
    if (!children.length) continue;
    const target = children.length === 1 ? children[0] : layer;
    if (target.getBounds && !target.getBounds().isValid()) continue;
    target.bindPopup(source => popupFor(original, source, target));
    target.on('click', () => selectResult(feature.id, false));
    overlay.addLayer(target);
    layers.set(feature.id, target);
    pins.track(feature.id, target, look, { title: featureName(original), detail: mainTag(original) === '—' ? '' : mainTag(original) });
  }
  pins.reveal();
  byId('result-count').textContent = countedFeatures(payload).toLocaleString();
  byId('source-label').textContent = label;
  byId('export').disabled = !features.length;
  byId('export-csv').disabled = !elements.some(isOsmRecord);
  byId('export-kml').disabled = byId('export-gpx').disabled = !features.length;
  syncExportMenu();
  if (byId('tab-json').getAttribute('aria-selected') === 'true') renderRaw();
  heat.refresh();
  clusters.refresh();
  minimap.refresh();
  terrain3d.refresh();
  sightChanged();
}

function resultPoint(item) {
  const location = coordinates(item);
  return location ? { lat: location[0], lon: location[1] } : null;
}

function sightChanged() {
  renderRows();
  sight.summarize(elements.filter(item => item.id != null).map(resultPoint).filter(Boolean));
}

// What each sortable column sorts by. Unnamed results and blank cells sort last.
function sortColumns(showSight) {
  const columns = {
    name: item => item.tags?.name || item.tags?.['name:en'] || null,
    tag: item => mainTag(item) === '—' ? null : mainTag(item),
    element: item => item.type,
    coordinates: item => coordinates(item)
  };
  if (changeMarks.size) columns.change = item => changeLabels[changeMarks.get(keyFor(item))];
  if (clueScores.size) columns.score = item => clueScores.get(keyFor(item));
  if (showSight) columns.sight = item => {
    const coord = coordinates(item);
    const inView = coord ? sight.visibility({ lat: coord[0], lon: coord[1] }) : null;
    return inView == null ? null : inView ? 'Yes' : 'No';
  };
  return columns;
}

function tableOrder(showSight = sight.hasViewshed(), items = elements) {
  return sortRows(items, sortState, sortColumns(showSight));
}

function showSortHeaders() {
  for (const button of byId('result-head').querySelectorAll('button[data-sort]')) {
    const value = ariaSort(sortState, button.dataset.sort);
    if (value === 'none') button.parentElement.removeAttribute('aria-sort');
    else button.parentElement.setAttribute('aria-sort', value);
  }
}

// The rows the table shows, filtered and sorted, across all pages.
function shownRows(showSight = sight.hasViewshed()) {
  const terms = parseResultFilter(byId('filter-results').value.trim());
  // Filtering first leaves fewer rows to sort, and gives the same order because the sort is stable.
  return tableOrder(showSight, terms.length ? elements.filter(item => resultMatches(item, terms)) : elements);
}

// What has keyboard focus in the table before a redraw, so it can be put back afterwards.
function tableFocus() {
  const active = document.activeElement;
  if (!active || active === document.body) return null;
  if (active.id === 'previous' || active.id === 'next') return { kind: active.id };
  const button = active.closest?.('#result-rows button.row-name');
  return button ? { kind: 'row', key: button.dataset.key } : null;
}

function restoreTableFocus(focus) {
  const target = focusAfterRender(focus, {
    keys: [...byId('result-rows').querySelectorAll('button.row-name:not(:disabled)')].map(button => button.dataset.key),
    previousDisabled: byId('previous').disabled,
    nextDisabled: byId('next').disabled
  });
  if (!target) return;
  const node = target.kind === 'row' ? [...byId('result-rows').querySelectorAll('button.row-name')].find(button => button.dataset.key === target.key)
    : target.kind === 'info' ? byId('page-info') : target.kind === 'filter' ? byId('filter-results') : byId(target.kind);
  node?.focus({ preventScroll: target.kind !== 'row' });
}

// Scrolls the table box so the selected row is in view, without scrolling the page around it.
function revealSelectedRow() {
  const row = byId('result-rows').querySelector('tr.is-selected');
  const wrap = row?.closest('.table-wrap');
  if (!wrap) return;
  const box = wrap.getBoundingClientRect();
  const rect = row.getBoundingClientRect();
  const top = box.top + (wrap.querySelector('thead')?.offsetHeight ?? 0);
  if (rect.top < top) wrap.scrollTop -= top - rect.top;
  else if (rect.bottom > box.bottom) wrap.scrollTop += rect.bottom - box.bottom;
}

function renderRows() {
  const filter = byId('filter-results').value.trim();
  const showSight = sight.hasViewshed();
  const focus = tableFocus();
  const filtered = shownRows(showSight);
  // A filter or a smaller result set can leave the page past the end; show the last page instead of nothing.
  page = Math.min(page, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));
  const offset = page * pageSize;
  byId('sight-heading-column').hidden = !showSight;
  const rows = filtered.slice(offset, offset + pageSize).map(item => {
    const key = keyFor(item);
    const row = element('tr', selected === key ? 'is-selected' : null);
    const name = element('button', 'row-name', featureName(item));
    name.dataset.key = key;
    if (selected === key) name.setAttribute('aria-current', 'true');
    name.disabled = !layers.has(key);
    name.addEventListener('click', () => selectResult(key, true));
    const coord = coordinates(item);
    const tag = element('span', 'osm-tag', mainTag(item));
    const values = [name, tag, element('span', 'element', item.type)];
    if (changeMarks.size) {
      const change = changeMarks.get(key);
      const cell = element('span', change ? `change change-${change}` : null, change ? changeLabels[change] : '—');
      if (change) cell.title = changeNote(change);
      values.push(cell);
    }
    if (clueScores.size) {
      const score = clueScores.get(key);
      values.push(element('span', 'clue-score', score == null ? '—' : `${Math.round(score)}%`));
    }
    if (showSight) {
      const inView = coord ? sight.visibility({ lat: coord[0], lon: coord[1] }) : null;
      const cell = element('span', inView == null ? null : inView ? 'sight-yes' : 'sight-no', inView == null ? '—' : inView ? 'Yes' : 'No');
      cell.title = inView == null ? 'Outside the line-of-sight radius' : inView ? 'Visible from the observer' : `Hidden by ${sight.blockedBy}`;
      values.push(cell);
    }
    values.push(coord ? coord.map(number => number.toFixed(5)).join(', ') : '—');
    values.forEach(value => {
      const cell = element('td');
      cell.append(value);
      row.append(cell);
    });
    return row;
  });
  if (!rows.length) {
    const row = element('tr', 'empty-row');
    const cell = emptyCell(emptyState({ filter, loaded: payload != null, running: controller != null, viewScoped }));
    cell.colSpan = 4 + (changeMarks.size ? 1 : 0) + (clueScores.size ? 1 : 0) + (showSight ? 1 : 0);
    row.append(cell);
    rows.push(row);
  }
  byId('result-rows').replaceChildren(...rows);
  byId('page-info').textContent = filtered.length
    ? `${offset + 1}–${Math.min(offset + pageSize, filtered.length)} of ${filtered.length.toLocaleString()} results`
    : '0 results';
  byId('previous').disabled = page === 0;
  byId('next').disabled = offset + pageSize >= filtered.length;
  const shown = byId('filter-count');
  shown.textContent = shownSummary(filtered.length, elements.length);
  shown.hidden = !shown.textContent;
  showSortHeaders();
  restoreTableFocus(focus);
}

function emptyCell(state) {
  const cell = element('td', 'empty-cell');
  const box = element('div', 'empty-state');
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', state.action === 'clear-filter' ? '#i-search' : '#i-map');
  icon.append(use);
  const text = element('div');
  text.append(element('p', 'empty-title', state.title), element('p', 'empty-hint', state.hint));
  const actions = {
    'clear-filter': ['Clear filter', () => {
      const filter = byId('filter-results');
      filter.value = '';
      page = 0;
      renderRows();
      filter.focus();
    }],
    'zoom-out': ['Zoom out', () => map.zoomOut()]
  };
  if (actions[state.action]) {
    const [label, onClick] = actions[state.action];
    const button = element('button', 'btn empty-action', label);
    button.type = 'button';
    button.addEventListener('click', onClick);
    text.append(button);
  }
  box.append(icon, text);
  cell.append(box);
  return cell;
}

function renderRaw() {
  byId('raw-json').textContent = payload ? JSON.stringify(payload, null, 2) : 'No query results yet.';
}

function setTab(view) {
  const table = view === 'table';
  for (const [id, active] of [['table', table], ['json', !table]]) {
    const tab = byId(`tab-${id}`);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    byId(`${id}-panel`).hidden = !active;
  }
  byId('filter-results').parentElement.hidden = !table;
  if (!table) renderRaw();
}

function exportResults() {
  if (!features.length) return;
  const data = { type: 'FeatureCollection', attribution: '© OpenStreetMap contributors, https://www.openstreetmap.org/copyright', features };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/geo+json' }));
  const link = element('a');
  link.href = url;
  link.download = 'atlas-query-results.geojson';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`Exported ${features.length.toLocaleString()} features with geometry`);
}

function exportCsv() {
  const { csv, count } = resultsToCsv(tableOrder(), { name: featureName, tag: mainTag, coordinates, scores: clueScores, changes: changeMarks, changeLabels });
  if (!count) return;
  // The byte order mark lets spreadsheet apps read names with accents as UTF-8.
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
  const link = element('a');
  link.href = url;
  link.download = 'atlas-query-results.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`Exported ${count.toLocaleString()} results as CSV`);
}

// KML for Google Earth keeps each result's shape; GPX gives GPS apps one waypoint per result.
function exportXml(format) {
  const build = format === 'kml' ? resultsToKml : resultsToGpx;
  const { xml, count } = build(elements, features, {
    title: resultsTitle, label: byId('source-label').textContent, name: featureName, tag: mainTag,
    scores: clueScores, changes: changeMarks, changeLabels, time: Date.now()
  });
  if (!count) return;
  const type = format === 'kml' ? 'application/vnd.google-earth.kml+xml' : 'application/gpx+xml';
  const url = URL.createObjectURL(new Blob([xml], { type }));
  const link = element('a');
  link.href = url;
  link.download = `atlas-query-results.${format}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`Exported ${count.toLocaleString()} results as ${format.toUpperCase()}`);
}

function readHistory() {
  let loaded;
  try {
    loaded = loadHistory(localStorage.getItem(historyStorageKey), localStorage.getItem(legacyHistoryKey));
  } catch {
    return [];
  }
  // Version 1 entries are copied to the new key once, and the old key is removed only after that write succeeds.
  if (loaded.migrated && writeHistory(loaded.entries)) {
    try { localStorage.removeItem(legacyHistoryKey); } catch {}
  }
  return loaded.entries;
}

function writeHistory(entries) {
  try {
    localStorage.setItem(historyStorageKey, serializeHistory(entries));
    return true;
  } catch {
    // Query results remain usable when local storage is blocked.
    return false;
  }
}

function rememberQuery(item) {
  writeHistory(addHistoryEntry(readHistory(), item));
}

function showDialog(title, content) {
  const dialog = byId('dialog');
  dialog.setAttribute('aria-labelledby', 'dialog-title');
  byId('dialog-title').textContent = title;
  byId('dialog-content').replaceChildren(content);
  dialog.showModal();
}

const historyLabel = ({ generated, description, source }) => generated?.clue
  ? `Clues · ${describeClueFeature(generated.plan.targets)}${generated.world ? ' · whole world' : ''}`
  : description || source.split('\n')[0].slice(0, 80);

function openHistoryEntry(entry) {
  if (controller) return;
  const { generated } = entry;
  setClueMode(Boolean(generated?.clue));
  if (generated?.clue) {
    worldScope = Boolean(generated.world);
    updateScopeUi();
    clueEditor.load(generated.plan);
    showRegion(null);
    prompt.value = '';
    updateCluePreview();
  } else {
    setQuery(entry.source, generated ?? null);
    prompt.value = entry.description || '';
  }
  showMessage('generate-message');
  byId('dialog').close();
  (generated?.clue ? byId('clue-target') : query).focus();
}

function historyIconButton(icon, label, className) {
  const button = element('button', `btn icon-btn ${className}`);
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', icon);
  svg.append(use);
  button.append(svg);
  return button;
}

// The history dialog: a filter, one row per entry with pin and remove buttons, and Clear unpinned with a confirm step.
function showHistory() {
  const filter = element('input', 'history-filter');
  Object.assign(filter, { type: 'search', placeholder: 'Filter by description or query', autocomplete: 'off', spellcheck: false });
  filter.setAttribute('aria-label', 'Filter query history');
  const list = element('ul', 'history-list');
  const note = element('p', 'history-note');
  note.setAttribute('role', 'status');
  const foot = element('div', 'history-foot');
  const clear = element('button', 'btn history-clear', 'Clear unpinned');
  const confirmClear = element('button', 'btn history-clear history-confirm', 'Clear');
  const cancelClear = element('button', 'btn history-clear', 'Cancel');
  const content = element('div', 'history');
  content.append(filter, list, note, foot);
  let confirming = false;
  const render = focus => {
    const entries = readHistory();
    const shown = filterHistory(entries, filter.value, historyLabel);
    const now = Date.now();
    const pinnable = canPin(entries);
    const rows = new Map();
    const historyRow = entry => {
      const key = historyEntryKey(entry);
      const label = historyLabel(entry);
      const row = element('li', entry.pinned ? 'history-item pinned' : 'history-item');
      const open = element('button', 'btn history-open');
      const when = element('span', 'history-time', relativeTime(entry.time, now));
      when.title = new Date(entry.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
      open.append(element('span', 'history-label', label), when);
      open.addEventListener('click', () => openHistoryEntry(entry));
      const pin = historyIconButton('#i-star', `${entry.pinned ? 'Unpin' : 'Pin'} ${label}`, 'history-pin');
      pin.setAttribute('aria-pressed', String(Boolean(entry.pinned)));
      pin.disabled = !entry.pinned && !pinnable;
      if (pin.disabled) pin.title = 'Unpin a query to pin another';
      pin.addEventListener('click', () => {
        writeHistory(setHistoryPin(readHistory(), key, !entry.pinned));
        render({ key, part: 'pin' });
      });
      const remove = historyIconButton('#i-close', `Remove ${label} from history`, 'history-remove');
      remove.addEventListener('click', () => {
        writeHistory(removeHistoryEntry(readHistory(), key));
        render({ key: historyEntryKey(shown[shown.indexOf(entry) + 1] ?? shown[shown.indexOf(entry) - 1] ?? entry), part: 'remove' });
      });
      row.append(open, pin, remove);
      rows.set(key, { open, pin, remove });
      return row;
    };
    // Entries sit under day headings (Pinned, Today, Yesterday, Past 7 days, Older), each its own list.
    list.replaceChildren(...groupHistory(shown, now).map(({ key, label, entries: grouped }) => {
      const group = element('li', `history-group history-group-${key}`);
      const heading = element('h3', 'history-group-heading', label);
      heading.id = `history-group-${key}`;
      const items = element('ul', 'history-group-list');
      items.setAttribute('aria-labelledby', heading.id);
      items.append(...grouped.map(historyRow));
      group.append(heading, items);
      return group;
    }));
    const unpinned = entries.filter(entry => !entry.pinned).length;
    if (!unpinned) confirming = false;
    note.textContent = !entries.length ? 'Successful queries you run will appear here.'
      : !shown.length ? 'No saved queries match the filter.' : '';
    note.hidden = !note.textContent;
    filter.hidden = !entries.length;
    foot.hidden = !unpinned;
    foot.replaceChildren(...(confirming
      ? [element('span', null, `Remove ${unpinned} unpinned ${unpinned === 1 ? 'query' : 'queries'}? Pinned queries stay.`), confirmClear, cancelClear]
      : [clear]));
    const target = focus?.key && rows.get(focus.key)?.[focus.part];
    if (target && !target.disabled) target.focus();
    else if (focus) (filter.hidden ? byId('dialog').querySelector('.dialog-head button') : filter).focus();
  };
  filter.addEventListener('input', () => render());
  clear.addEventListener('click', () => {
    confirming = true;
    render();
    cancelClear.focus();
  });
  cancelClear.addEventListener('click', () => {
    confirming = false;
    render();
    clear.focus();
  });
  confirmClear.addEventListener('click', () => {
    confirming = false;
    writeHistory(clearUnpinned(readHistory()));
    render({});
  });
  render();
  showDialog('Query history', content);
  if (!filter.hidden) filter.focus();
}

// Redoes an open popup's size, position and pan after its content grew. popup.update() would instead
// rebuild the whole popup from popupFor, dropping what was just added (Leaflet 1.9.4 internals).
// `owner` is the layer the popup is bound to, which for a group is not the child that opened it.
function relayoutPopup(owner, section) {
  const popup = owner?.getPopup?.();
  if (!section.isConnected || !popup?.isOpen?.()) return;
  popup._updateLayout();
  popup._updatePosition();
  popup._adjustPan();
}

// Imagery history: the dates Esri's World Imagery changed at a result, each with its capture date.
function imageryHistorySection(lat, lon, owner) {
  const section = element('div', 'popup-imagery');
  const button = element('button', 'popup-maps-link', 'Imagery history');
  button.type = 'button';
  button.title = 'List the dates Esri satellite imagery of this spot changed, from 2014 to now';
  section.append(button);
  const zoom = Math.min(18, Math.max(14, Math.round(map.getZoom())));
  const tile = tileFor(lat, lon, zoom);
  const key = `${tile.z}/${tile.x}/${tile.y}`;
  const refresh = () => relayoutPopup(owner, section);
  const show = history => {
    button.remove();
    section.append(imageryHistoryList(history));
    refresh();
  };
  const fail = () => {
    imageryHistories.delete(key);
    button.disabled = false;
    button.textContent = 'Imagery history';
    section.querySelector('.popup-imagery-note')?.remove();
    section.append(element('p', 'popup-imagery-note', 'Esri imagery history is temporarily unavailable. Try again.'));
    refresh();
  };
  button.addEventListener('click', () => {
    button.disabled = true;
    button.textContent = 'Checking imagery…';
    if (!imageryHistories.has(key)) {
      imageryHistories.set(key, loadWayback().then(releases => imageryHistory(releases, lat, lon, zoom)));
    }
    imageryHistories.get(key).then(show, fail);
  });
  return section;
}

// Wikidata facts for a result with a wikidata tag, loaded when its popup opens and kept for the session.
// `owner` is the layer the popup is bound to; `source` is the layer that opened it, a child of a group owner.
function wikidataSection(tag, source, owner) {
  const id = wikidataId(tag);
  if (!id) return null;
  const section = element('div', 'popup-wikidata');
  section.append(element('p', 'popup-wikidata-title', 'Wikidata'));
  const note = element('p', 'popup-wikidata-note', 'Loading Wikidata…');
  // A closed popup fades out while still in the page, so a flag, not isConnected, says whether to write.
  let open = true;
  source?.once?.('popupclose', () => {
    open = false;
    wikidata.cancel(id);
  });
  // The section grows after Leaflet laid the popup out, so the popup is laid out again (see relayoutPopup).
  const relayout = () => {
    if (open) relayoutPopup(owner, section);
  };
  const draw = facts => {
    note.remove();
    section.append(wikidataFacts(facts, relayout));
  };
  const cached = wikidata.cached(id);
  if (cached) {
    draw(cached);
    return section;
  }
  section.append(note);
  wikidata.load(id).then(facts => {
    if (!open || !section.isConnected) return;
    draw(facts);
    relayout();
  }, () => {
    if (!open || !section.isConnected) return;
    note.textContent = "Couldn't reach Wikidata";
    relayout();
  });
  return section;
}

function wikidataFacts(facts, relayout) {
  const box = element('div');
  const page = element('a', 'popup-wikidata-link', facts.missing ? `Wikidata has no item ${facts.id}` : `View ${facts.id} on Wikidata`);
  page.href = facts.url;
  page.target = '_blank';
  page.rel = 'noopener noreferrer';
  if (facts.missing) {
    box.append(page);
    return box;
  }
  if (facts.image) {
    const link = element('a', 'popup-wikidata-image');
    link.href = facts.image.page;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.title = 'Image from Wikimedia Commons. Select for its author and license.';
    const image = element('img');
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.alt = facts.image.alt;
    image.addEventListener('load', () => relayout?.());
    image.addEventListener('error', () => {
      link.remove();
      relayout?.();
    });
    image.src = facts.image.url;
    link.append(image);
    box.append(link);
  }
  if (facts.label) box.append(element('p', 'popup-wikidata-label', facts.label));
  if (facts.description) box.append(element('p', 'popup-wikidata-note', facts.description));
  const list = element('dl');
  for (const [term, value] of [['Inception', facts.inception], ['Opened', facts.opened], ['Heritage', facts.heritage.join('; ')]]) {
    if (value) list.append(element('dt', null, term), element('dd', null, value));
  }
  if (list.childElementCount) box.append(list);
  box.append(page);
  return box;
}

function imageryHistoryList(history) {
  const wrapper = element('div');
  if (!history.length) {
    wrapper.append(element('p', 'popup-imagery-note', 'Esri has no high-resolution imagery for this spot.'));
    return wrapper;
  }
  const count = history.length === 1 ? 'One image of this spot since 2014' : `${history.length} different images of this spot since 2014`;
  wrapper.append(element('p', 'popup-imagery-note', `${count}, oldest first. Select a date to show that imagery.`));
  const list = element('ol', 'popup-imagery-list');
  for (const { release, day, metadata } of history) {
    const row = element('li');
    const label = metadata?.captured ? `Taken ${formatDay(metadata.captured)}` : `Released ${formatDay(day)}`;
    const pick = element('button', 'popup-imagery-date', label);
    pick.type = 'button';
    pick.title = `Show the ${formatDay(day)} Wayback release`;
    pick.addEventListener('click', () => showWaybackAt(release));
    const details = [
      metadata?.captured ? `released ${formatDay(day)}` : 'capture date unknown',
      metadata?.provider || metadata?.source,
      metadata?.resolution ? `${metadata.resolution < 1 ? metadata.resolution.toFixed(2) : metadata.resolution.toFixed(1)} m` : ''
    ].filter(Boolean).join(' · ');
    row.append(pick, element('span', null, details));
    list.append(row);
  }
  wrapper.append(list);
  return wrapper;
}

function showCoordinates() {
  const { lat, lng } = map.getCenter().wrap();
  byId('map-coords').textContent = `${Math.abs(lat).toFixed(4)}° ${lat < 0 ? 'S' : 'N'}  ·  ${Math.abs(lng).toFixed(4)}° ${lng < 0 ? 'W' : 'E'}`;
  byId('map-label').textContent = isNearHome(lat, lng) ? home.label : 'Map viewport';
}

query.addEventListener('input', () => {
  generatedPlan = null;
  updateEditor();
  showMessage('generate-message');
  showMessage('run-message');
});
historyMode.addEventListener('change', () => {
  updateTimeMachine();
  if (historyMode.value !== 'now' && !historyDate.value) historyDate.focus();
});
historyDate.addEventListener('change', updateTimeMachine);
byId('mode-query').addEventListener('click', () => setClueMode(false));
byId('mode-clues').addEventListener('click', () => setClueMode(true));
byId('scope-view').addEventListener('click', () => setWorldScope(false));
byId('scope-world').addEventListener('click', () => setWorldScope(true));
byId('clue-example').addEventListener('click', () => {
  clueEditor.load(churchClueExample);
  showRegion(null);
  prompt.value = 'A church with a roundabout within 150 m and a river within 300 m, but no mainline railway within 1 km.';
  showMessage('generate-message');
  updateCluePreview();
});
generate.addEventListener('click', generateQuery);
byId('photo-meta-show').addEventListener('click', () => {
  const location = photoInput.get()?.metadata?.location;
  if (location) showPhotoLocation(location);
});
byId('photo-meta-imagery').addEventListener('click', showPhotoImagery);
byId('region-show').addEventListener('click', () => {
  if (regionGuess) showLocation(regionGuess);
});
document.addEventListener('paste', event => {
  if (clueMode && !controller) photoInput.pasted(event);
});
// A file dropped beside the photo box (or anywhere else that doesn't take files) would replace the app with
// the file. The drop is cancelled, and a photo missed in clue mode gets a pointer to the box.
guardFileDrops(document, event => {
  if (clueMode && Array.from(event.dataTransfer?.files ?? []).some(isPhotoFile)) {
    showMessage('generate-message', 'Drop the photo on the photo box to add it.');
  }
});
run.addEventListener('click', runQuery);
byId('view-search').addEventListener('click', runQuery);
for (const button of document.querySelectorAll('[data-example]')) {
  button.addEventListener('click', () => setExample(button.dataset.example));
}
byId('copy-query').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(query.value);
    toast('Query copied');
  } catch {
    query.focus();
    query.select();
    toast('Query selected for copying');
  }
});
byId('copy-link').addEventListener('click', async () => {
  let clues = null;
  if (clueMode) {
    try {
      clues = shareablePlan(clueEditor.read());
    } catch (error) {
      toast(error.message);
      return;
    }
    if (!clues) {
      toast('Fix the clues to share them');
      return;
    }
  } else if (!query.value.trim()) {
    toast('Enter a query to share');
    return;
  }
  const center = map.getCenter();
  const hash = buildShareHash(query.value, { lat: center.lat, lng: L.Util.wrapNum(center.lng, [-180, 180], true), zoom: map.getZoom() }, shareState(), clues);
  history.replaceState(null, '', hash);
  try {
    await navigator.clipboard.writeText(location.href);
    toast('Link copied. It opens this query and view.');
  } catch {
    toast('Link is in the address bar for copying');
  }
});
byId('zoom-in').addEventListener('click', () => map.zoomIn());
byId('zoom-out').addEventListener('click', () => map.zoomOut());
byId('fit-map').addEventListener('click', () => {
  const bounds = overlay.getBounds();
  if (bounds.isValid()) camera.moveTo({ bounds: bounds.pad(.12), maxZoom: 16 }, { label: 'All results' });
  else camera.moveTo({ center: home.center, zoom: home.zoom }, { label: home.label });
});
const locateButton = byId('locate-me');
const locationLayer = L.layerGroup().addTo(map);
locateButton.addEventListener('click', () => {
  locateButton.disabled = true;
  map.locate({ setView: false, enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
});
map.on('locationfound', ({ latlng, accuracy }) => {
  locateButton.disabled = false;
  locationLayer.clearLayers();
  L.circle(latlng, { radius: accuracy, color: '#5ce4c8', weight: 1, fillOpacity: .08, interactive: false }).addTo(locationLayer);
  L.circleMarker(latlng, { radius: 6, color: '#0f1419', weight: 2, fillColor: '#5ce4c8', fillOpacity: 1, interactive: false }).addTo(locationLayer);
  camera.moveTo({ center: latlng, zoom: zoomForAccuracy(accuracy) }, { label: 'Your location' });
  toast(`Map moved to your location, accurate to about ${Math.round(accuracy).toLocaleString()} m`);
});
map.on('locationerror', ({ code }) => {
  locateButton.disabled = false;
  toast(locateErrorMessage(code));
});
const layerPicker = byId('map-layer-picker');
const layerToggle = byId('map-style');
const layerOptions = layerPicker.querySelectorAll('[data-basemap]');
function selectBasemap(requested) {
  // The plain Satellite basemap (EOxCloudless 2016) was retired for Wayback, which is sharper and dated.
  const name = legacyBasemap(requested);
  setBasemap(name);
  for (const option of layerOptions) option.setAttribute('aria-pressed', String(option.dataset.basemap === name));
  layerToggle.title = `Basemap: ${[...layerOptions].find(option => option.dataset.basemap === name).textContent}`;
  layerToggle.setAttribute('aria-label', layerToggle.title);
}
for (const button of layerOptions) {
  button.addEventListener('click', () => {
    selectBasemap(button.dataset.basemap);
    layerPicker.open = false;
    layerToggle.focus();
  });
}
byId('wayback-release').addEventListener('change', event => {
  waybackChoice = event.target.value;
  showWaybackRelease();
});
gibsLayerPicker.addEventListener('change', showGibsDay);
gibsFollow.addEventListener('change', showGibsDay);
gibsDateInput.addEventListener('change', () => {
  gibsFollow.checked = false;
  showGibsDay();
});
document.addEventListener('pointerdown', event => {
  if (layerPicker.open && !layerPicker.contains(event.target)) layerPicker.open = false;
});
layerPicker.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !layerPicker.open) return;
  layerPicker.open = false;
  layerToggle.focus();
});
// The basemap picker closes with the other menus: when one of them opens, when focus leaves it, and on Escape.
layerPicker.addEventListener('focusout', event => {
  if (layerPicker.open && event.relatedTarget && !layerPicker.contains(event.relatedTarget)) layerPicker.open = false;
});
linkMenu({ details: layerPicker, close: () => { layerPicker.open = false; } });
// Every map tool but zoom, fit and the basemap sits in the Map tools menu; see map-tools-menu.js.
createMapToolsMenu({ details: byId('map-tools'), panel: mapPanel });
const exportMenu = byId('export-menu');
const exportButtons = ['export', 'export-csv', 'export-kml', 'export-gpx'].map(byId);
createDisclosureMenu({ details: exportMenu, items: exportButtons });
// With nothing to export the menu stays shut and says why, rather than opening onto four greyed-out rows.
function syncExportMenu() {
  const empty = ['export', 'export-csv', 'export-kml', 'export-gpx'].every(id => byId(id).disabled);
  const summary = byId('export-menu-toggle');
  summary.setAttribute('aria-disabled', String(empty));
  summary.title = empty ? 'Run a query to export its results' : 'Download the results';
  if (empty) byId('export-menu').open = false;
}
byId('export-menu-toggle').addEventListener('click', event => {
  if (byId('export-menu-toggle').getAttribute('aria-disabled') !== 'true') return;
  event.preventDefault();
  toast('Run a query to export its results');
});
byId('export').addEventListener('click', exportResults);
byId('trace-selected').addEventListener('click', () => {
  const item = selectedItem();
  if (item) tracer.start(item, coordinates(item));
});
byId('export-csv').addEventListener('click', exportCsv);
byId('export-kml').addEventListener('click', () => exportXml('kml'));
byId('export-gpx').addEventListener('click', () => exportXml('gpx'));
byId('tab-table').addEventListener('click', () => setTab('table'));
byId('tab-json').addEventListener('click', () => setTab('json'));
document.querySelector('[role="tablist"]').addEventListener('keydown', event => {
  if (event.target.getAttribute('role') !== 'tab' || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const view = event.key === 'Home' ? 'table' : event.key === 'End' ? 'json' : event.target.id === 'tab-table' ? 'json' : 'table';
  setTab(view);
  byId(`tab-${view}`).focus();
});
byId('previous').addEventListener('click', () => { page--; renderRows(); });
byId('next').addEventListener('click', () => { page++; renderRows(); });
byId('filter-results').addEventListener('input', () => { page = 0; renderRows(); });
byId('result-head').addEventListener('click', event => {
  const button = event.target.closest('button[data-sort]');
  if (!button) return;
  sortState = nextSort(sortState, button.dataset.sort);
  page = 0;
  renderRows();
});
byId('help-button').addEventListener('click', () => showDialog('Using Atlas Query', byId('help-content').content.cloneNode(true)));
byId('history-button').addEventListener('click', showHistory);
// Pins take the theme's colors from the variables in themes.css; Classic and Command keep the original palette.
function applyPinTheme(theme) {
  if (theme === 'classic' || theme === 'command') {
    setPinPalette(null);
    return;
  }
  const style = getComputedStyle(document.documentElement);
  const read = name => style.getPropertyValue(`--${name}`);
  setPinPalette({ pin: read('pin'), ok: read('ok'), danger: read('danger'), warn: read('warn'), muted: read('muted'), background: read('bg'), text: read('text') });
}
// Map tools that draw with JavaScript take the theme's --map-tool-* colors, then redraw what they show.
function applyMapToolColors() {
  applyMapToolTheme(document.documentElement);
  for (const tool of [measure, sight, sun, tracer, coordinateHud]) tool?.retheme?.();
}
const themeMenu = byId('theme-menu');
const themePicker = createThemePicker({
  menu: themeMenu,
  options: byId('theme-options'),
  onChange: theme => {
    applyPinTheme(theme);
    pins.retheme();
    applyMapToolColors();
    // A street basemap follows the theme's tone; imagery stays as it is.
    const next = preferredBasemap(theme, basemap);
    if (next !== basemap) selectBasemap(next);
  }
});
// The Theme menu opens from the keyboard on the current theme.
createDisclosureMenu({ details: themeMenu, items: themePicker.buttons, preferChecked: true });
applyPinTheme(themePicker.theme);
pins.retheme();
applyMapToolColors();
selectBasemap(basemap);
createCommandPalette({ dialog: byId('command-palette'), button: byId('palette-button'), isBlocked: () => byId('dialog').open });
byId('server-button').addEventListener('click', () => {
  const content = element('div', 'server-options');
  const label = element('label', null, 'Server used for live queries');
  label.htmlFor = 'overpass-server';
  const select = element('select');
  select.id = 'overpass-server';
  for (const [key, server] of Object.entries(servers)) select.append(new Option(server.label, key));
  select.value = serverChoice;
  select.addEventListener('change', () => {
    serverChoice = select.value;
    byId('dialog').close();
    toast(`Server set to ${servers[serverChoice].label}`);
  });
  content.append(label, select, element('p', null, 'Automatic uses a regional server for viewport queries within North America and a global server elsewhere, and moves on to the next server, ending with overpass-api.de, when one is down or busy. Time machine searches use overpass-api.de, which keeps OpenStreetMap history.'));
  showDialog('Overpass server', content);
});
byId('open-turbo').addEventListener('click', () => {
  if (!query.value.trim()) {
    toast('Enter a query to open in Overpass Turbo');
    return;
  }
  const center = map.getCenter();
  const view = { lat: center.lat, lng: L.Util.wrapNum(center.lng, [-180, 180], true), zoom: map.getZoom() };
  window.open(turboUrl(query.value, view), '_blank', 'noopener');
});
document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !byId('dialog').open) {
    event.preventDefault();
    runQuery();
  }
});
map.on('moveend', () => {
  if (worldSearch()) {
    // A whole world search does not depend on the map view.
  } else if (clueMode && !controller && byId('clue-target').value.trim()) {
    updateCluePreview(true, true);
  } else if ((generatedPlan?.plan.nearby || generatedPlan?.plan.constraints?.length) && generatedPlan.plan.scope !== 'area' && !controller) {
    try {
      const refreshed = compileQueryPlan(generatedPlan.plan, viewport(), generatedPlan.area);
      if (refreshed.query !== query.value) setQuery(refreshed.query, generatedPlan, { keepRunMessage: true });
    } catch (error) {
      showMessage('run-message', error.message, true);
    }
  }
  showCoordinates();
  // Search this map area would search the travel-time area instead while that limit is on, so it stays hidden.
  if (!worldSearch() && !reach.limit()) mapPanel.classList.add('map-moved');
});

const yearAgo = new Date();
yearAgo.setFullYear(yearAgo.getFullYear() - 1);
historyDate.max = localDay(new Date());
historyDate.value = localDay(yearAgo);
historyMode.value = 'now';
updateTimeMachine();
setExample('cafes');
openSharedQuery();
window.addEventListener('hashchange', openSharedQuery);
setTab('table');
showCoordinates();
renderRows();
byId('export').disabled = true;
byId('export-csv').disabled = true;
byId('export-kml').disabled = true;
byId('export-gpx').disabled = true;
syncExportMenu();
if (/Mac|iPhone|iPad/.test(navigator.platform)) run.querySelector('kbd').textContent = '⌘ ↵';
initializeAssistant();
