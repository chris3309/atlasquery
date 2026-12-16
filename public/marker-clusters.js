import {
  badgeSize, buildClusterIndex, clusterLeaves, clusterPreference, clusterStorageKey, clusterThreshold, countLabel,
  countPoints, ease, expansionZoom, flagKind, getClusters, isFlagged, nodeAt, nodeKey, spiderfyPositions,
  transitionPlan, visibleZoom
} from './clustering.js';

const svgNS = 'http://www.w3.org/2000/svg';
const motionMs = 420;
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function savedPreference() {
  try {
    return clusterPreference(localStorage.getItem(clusterStorageKey));
  } catch {
    return true;
  }
}

function savePreference(on) {
  try {
    localStorage.setItem(clusterStorageKey, on ? 'on' : 'off');
  } catch {
    // Storage can be unavailable; the toggle still works for this visit.
  }
}

function flagWords(kind, flagged) {
  if (kind === 'added') return `${flagged.toLocaleString()} added`;
  if (kind === 'fit') return `${flagged.toLocaleString()} best fit`;
  return '';
}

// A round glass badge: the count over a ring whose teal arc shows the flagged share.
function badgeElement(node, kind) {
  const size = badgeSize(node.count);
  const badge = document.createElement('div');
  badge.className = `cluster-badge${kind ? '' : ' is-plain'}`;
  badge.style.setProperty('--size', `${size}px`);
  const ring = document.createElementNS(svgNS, 'svg');
  ring.setAttribute('class', 'cluster-ring');
  ring.setAttribute('viewBox', `0 0 ${size} ${size}`);
  ring.setAttribute('aria-hidden', 'true');
  const radius = size / 2 - 2.5;
  const circumference = 2 * Math.PI * radius;
  for (const part of ['track', 'arc']) {
    // A zero-length arc with round caps would still draw a dot, so it is left out.
    if (part === 'arc' && (!kind || !node.flagged)) continue;
    const circle = document.createElementNS(svgNS, 'circle');
    circle.setAttribute('class', `cluster-ring-${part}`);
    circle.setAttribute('cx', String(size / 2));
    circle.setAttribute('cy', String(size / 2));
    circle.setAttribute('r', String(radius));
    if (part === 'arc') {
      circle.setAttribute('transform', `rotate(-90 ${size / 2} ${size / 2})`);
      circle.style.setProperty('--arc', `${(circumference * node.flagged / node.count).toFixed(2)}px`);
      circle.style.setProperty('--circ', `${circumference.toFixed(2)}px`);
    }
    ring.append(circle);
  }
  const count = document.createElement('span');
  count.className = 'cluster-count';
  count.textContent = countLabel(node.count);
  badge.append(ring, count);
  return badge;
}

// Groups result pins into clusters when many are in view. App code owns the pins (circle markers
// with their popups); this module takes them out of the results overlay while clustering is on,
// and puts the ones to draw into its own layer group. `layers` is the app's map from result key to
// layer, read on refresh(). `scores` and `changes` return the clue fit and time machine marks.
export function createMarkerClusters({ map, overlay, layers, toggle, scores = () => new Map(), changes = () => new Map(), notify = () => {} }) {
  const group = L.layerGroup();
  let enabled = savedPreference();
  let engaged = false;
  let index = null;
  let kind = null;
  let leafLayers = [];
  let leafLatLngs = [];
  let leafBounds = L.latLngBounds([]);
  const leafByKey = new Map();
  const displayed = new Map();
  const leaving = new Set();
  let raw = true;
  let pinned = null;
  let spider = null;
  let tweens = [];
  let tweenFrame = 0;
  let viewFrame = 0;

  // Sits in the results overlay while clustering is engaged so that fitting the results still
  // covers the clustered pins.
  const Host = L.Layer.extend({
    getBounds: () => leafBounds,
    onAdd() {
      group.addTo(map);
      update();
    },
    onRemove() {
      clearDrawn();
      group.remove();
    }
  });
  const host = new Host();

  function finishTweens() {
    cancelAnimationFrame(tweenFrame);
    const list = tweens;
    tweens = [];
    for (const tween of list) {
      tween.layer.setLatLng(tween.to);
      tween.done?.();
    }
  }

  function runTweens(list, done) {
    finishTweens();
    if (!list.length) {
      done?.();
      return;
    }
    if (reducedMotion()) {
      tweens = list;
      finishTweens();
      done?.();
      return;
    }
    tweens = list;
    const start = performance.now();
    const step = now => {
      const t = Math.min(1, (now - start) / motionMs);
      const e = ease(t);
      for (const tween of tweens) {
        tween.layer.setLatLng([tween.from.lat + (tween.to.lat - tween.from.lat) * e, tween.from.lng + (tween.to.lng - tween.from.lng) * e]);
      }
      if (t < 1) tweenFrame = requestAnimationFrame(step);
      else {
        finishTweens();
        done?.();
      }
    };
    tweenFrame = requestAnimationFrame(step);
  }

  function latLngOf(node) {
    return node.leaf != null ? leafLatLngs[node.leaf] : L.latLng(node.lat, node.lon);
  }

  function offsetBetween(from, to) {
    const a = map.latLngToLayerPoint(from);
    const b = map.latLngToLayerPoint(to);
    return { x: Math.round(a.x - b.x), y: Math.round(a.y - b.y) };
  }

  function fadeIn(layer) {
    const element = layer.getElement?.();
    if (!element || reducedMotion()) return;
    element.classList.add('cluster-fade-in');
    setTimeout(() => element.classList.remove('cluster-fade-in'), motionMs);
  }

  function describe(node) {
    const flags = flagWords(kind, node.flagged);
    return `${node.count.toLocaleString()} results${flags ? `, ${flags}` : ''}. Select to ${expansionZoom(node) > map.getMaxZoom() || map.getZoom() >= map.getMaxZoom() ? 'spread them out' : 'zoom in'}.`;
  }

  function addCluster(node, { from, merging } = {}) {
    const size = badgeSize(node.count);
    const badge = badgeElement(node, kind);
    const marker = L.marker(latLngOf(node), {
      icon: L.divIcon({ html: badge, className: 'cluster-icon', iconSize: [size, size] }),
      keyboard: true,
      riseOnHover: true,
      zIndexOffset: Math.min(900, node.count)
    });
    marker.on('click', () => clusterClicked(node));
    group.addLayer(marker);
    const icon = marker.getElement();
    if (icon) {
      icon.setAttribute('role', 'button');
      icon.setAttribute('aria-label', describe(node));
      icon.title = describe(node);
      L.DomEvent.on(icon, 'keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        L.DomEvent.stop(event);
        clusterClicked(node);
      });
    }
    if (!reducedMotion()) {
      if (from) {
        const offset = offsetBetween(latLngOf(from), latLngOf(node));
        badge.style.setProperty('--from-x', `${offset.x}px`);
        badge.style.setProperty('--from-y', `${offset.y}px`);
      }
      // A cluster that its parts are flying into appears as they arrive.
      if (merging) badge.style.animationDelay = '140ms';
      badge.classList.add('is-entering');
      badge.addEventListener('animationend', event => {
        if (event.target === badge) badge.classList.remove('is-entering');
      });
    }
    displayed.set(nodeKey(node), { node, layer: marker, badge });
  }

  function addLeaf(node, from, entering) {
    const layer = leafLayers[node.leaf];
    layer.setLatLng(leafLatLngs[node.leaf]);
    group.addLayer(layer);
    displayed.set(nodeKey(node), { node, layer });
    if (from) entering.push({ layer, from: latLngOf(from), to: leafLatLngs[node.leaf] });
    else fadeIn(layer);
  }

  function removeDrawn(key, to, leavingLeaves) {
    const entry = displayed.get(key);
    displayed.delete(key);
    if (!entry) return;
    const { node, layer, badge } = entry;
    if (node.leaf != null) {
      if (to && !reducedMotion()) {
        leavingLeaves.push({
          layer,
          from: leafLatLngs[node.leaf],
          to: latLngOf(to),
          done: () => {
            if (!displayed.has(key) && !spider?.leaves.includes(node.leaf)) group.removeLayer(layer);
            layer.setLatLng(leafLatLngs[node.leaf]);
          }
        });
      } else {
        group.removeLayer(layer);
      }
      return;
    }
    if (!to || reducedMotion() || !badge) {
      group.removeLayer(layer);
      return;
    }
    const offset = offsetBetween(latLngOf(to), latLngOf(node));
    badge.style.setProperty('--to-x', `${offset.x}px`);
    badge.style.setProperty('--to-y', `${offset.y}px`);
    badge.classList.remove('is-entering');
    badge.classList.add('is-leaving');
    layer.getElement()?.style.setProperty('pointer-events', 'none');
    layer.getElement()?.removeAttribute('tabindex');
    leaving.add(layer);
    setTimeout(() => {
      leaving.delete(layer);
      group.removeLayer(layer);
    }, motionMs);
  }

  function clearDrawn() {
    unspiderfy();
    finishTweens();
    for (const layer of leaving) group.removeLayer(layer);
    leaving.clear();
    for (const { layer } of displayed.values()) group.removeLayer(layer);
    displayed.clear();
  }

  function viewBox(bounds) {
    return [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
  }

  // Works out which clusters and pins to draw for the current view and animates the difference.
  function update() {
    cancelAnimationFrame(viewFrame);
    if (!engaged || !index || !map.hasLayer(group)) return;
    finishTweens();
    const zoom = map.getZoom();
    const view = map.getBounds();
    const inView = countPoints(getClusters(index, viewBox(view), zoom));
    raw = inView <= clusterThreshold || zoom > index.maxZoom;
    const level = raw ? index.maxZoom + 1 : zoom;
    const next = getClusters(index, viewBox(view.pad(.3)), level);
    if (spider && (raw || spider.zoom !== zoom || !next.includes(spider.node))) unspiderfy();
    if (pinned != null && !spider?.leaves.includes(pinned) && !next.some(node => node.leaf === pinned)) next.push(index.leaves[pinned]);

    const previous = [...displayed.values()].map(entry => entry.node);
    const { enter, leave } = transitionPlan(previous, next);
    const motion = [];
    for (const { node, to } of leave) removeDrawn(nodeKey(node), to, motion);
    const targets = new Set(leave.filter(item => item.to).map(item => nodeKey(item.to)));
    for (const { node, from } of enter) {
      if (node.leaf != null) addLeaf(node, from, motion);
      else addCluster(node, { from, merging: targets.has(nodeKey(node)) });
    }
    runTweens(motion);
  }

  function scheduleUpdate() {
    cancelAnimationFrame(viewFrame);
    viewFrame = requestAnimationFrame(update);
  }

  function moveTo(latlng, zoom, done) {
    if (done) map.once('moveend', done);
    if (reducedMotion()) map.setView(latlng, zoom, { animate: false });
    else if (zoom === map.getZoom()) map.panTo(latlng, { duration: .45, easeLinearity: .2 });
    else map.flyTo(latlng, zoom, { duration: .7, easeLinearity: .2 });
  }

  function clusterClicked(node) {
    if (spider?.node === node) {
      unspiderfy();
      return;
    }
    const max = map.getMaxZoom();
    const zoom = map.getZoom();
    const bounds = L.latLngBounds([node.south, node.west], [node.north, node.east]);
    const target = Math.min(max, Math.max(map.getBoundsZoom(bounds, false, L.point(90, 90)), expansionZoom(node)));
    if (target <= zoom) {
      spiderfy(node);
      return;
    }
    moveTo(bounds.getCenter(), target);
  }

  // Fans the pins of a cluster that cannot split any further out around it, joined by short legs.
  function spiderfy(node, done) {
    if (spider) {
      unspiderfy();
      update();
    }
    finishTweens();
    const entry = displayed.get(nodeKey(node));
    const leaves = clusterLeaves(node);
    const center = latLngOf(node);
    const centerPoint = map.latLngToLayerPoint(center);
    const offsets = spiderfyPositions(leaves.length);
    const legs = L.layerGroup().addTo(map);
    const motion = [];
    leaves.forEach((leaf, i) => {
      const target = map.layerPointToLatLng(centerPoint.add([offsets[i].x, offsets[i].y]));
      const leg = L.polyline([center, target], { className: 'cluster-leg', color: '#5ce4c8', weight: 1.4, opacity: .75, interactive: false }).addTo(legs);
      leg.getElement?.()?.setAttribute('pathLength', '1');
      const layer = leafLayers[leaf];
      displayed.delete(`p${leaf}`);
      layer.options.bubblingMouseEvents = false;
      group.addLayer(layer);
      layer.bringToFront();
      layer.setLatLng(center);
      motion.push({ layer, from: center, to: target });
    });
    entry?.badge?.classList.add('is-spidered');
    spider = { node, leaves, legs, badge: entry?.badge, zoom: map.getZoom() };
    runTweens(motion, done);
  }

  function unspiderfy() {
    if (!spider) return;
    const { leaves, legs, badge } = spider;
    spider = null;
    finishTweens();
    legs.remove();
    badge?.classList.remove('is-spidered');
    for (const leaf of leaves) {
      const layer = leafLayers[leaf];
      layer.options.bubblingMouseEvents = true;
      group.removeLayer(layer);
      layer.setLatLng(leafLatLngs[leaf]);
    }
    scheduleUpdate();
  }

  function engage() {
    if (engaged || !index || !enabled || index.size <= clusterThreshold) return;
    engaged = true;
    for (const layer of leafLayers) if (layer) overlay.removeLayer(layer);
    overlay.addLayer(host);
  }

  function disengage() {
    if (!engaged) return;
    engaged = false;
    overlay.removeLayer(host);
    clearDrawn();
    leafLayers.forEach((layer, leaf) => {
      if (!layer) return;
      layer.setLatLng(leafLatLngs[leaf]);
      overlay.addLayer(layer);
    });
  }

  // Rebuilds the index from the app's current result layers. Call after each new set of results;
  // the overlay has just been cleared, so nothing of the previous results is drawn any more.
  function refresh() {
    engaged = false;
    clearDrawn();
    group.remove();
    pinned = null;
    leafByKey.clear();
    leafLayers = [];
    leafLatLngs = [];
    const points = [];
    const marks = { scores: scores(), changes: changes() };
    kind = flagKind(marks);
    for (const [key, layer] of layers) {
      if (!(layer instanceof L.CircleMarker)) continue;
      const latlng = layer.getLatLng();
      const leaf = points.length;
      points.push({ lat: latlng.lat, lon: latlng.lng, flag: isFlagged(kind, { score: marks.scores.get(key), change: marks.changes.get(key) }) });
      leafLayers.push(layer);
      leafLatLngs.push(latlng.clone());
      leafByKey.set(key, leaf);
      layer.on('popupopen', () => { pinned = leaf; });
      layer.on('popupclose', () => {
        if (pinned !== leaf) return;
        pinned = null;
        scheduleUpdate();
      });
    }
    leafBounds = L.latLngBounds(leafLatLngs);
    index = points.length > clusterThreshold ? buildClusterIndex(points, { maxZoom: map.getMaxZoom() }) : null;
    engage();
  }

  // Shows one result's pin and opens its popup, zooming in until its cluster splits, or fanning
  // the cluster out when it cannot split. Returns false when the app should handle it as usual.
  function reveal(key) {
    if (!engaged) return false;
    const leaf = leafByKey.get(key);
    if (leaf == null) return false;
    const layer = leafLayers[leaf];
    const latlng = leafLatLngs[leaf];
    const max = map.getMaxZoom();
    const zoom = map.getZoom();
    const alone = displayed.has(`p${leaf}`) || spider?.leaves.includes(leaf);
    const target = alone ? zoom : Math.max(zoom, Math.min(max, visibleZoom(index, leaf)));
    if (!spider?.leaves.includes(leaf)) unspiderfy();
    pinned = leaf;
    const open = () => {
      update();
      const node = raw ? null : nodeAt(index, leaf, map.getZoom());
      if (node && node.leaf == null && !spider) {
        spiderfy(node, () => layer.openPopup());
        return;
      }
      layer.openPopup();
    };
    if (target === zoom && map.getBounds().pad(-.1).contains(spider?.leaves.includes(leaf) ? layer.getLatLng() : latlng)) open();
    else moveTo(latlng, target, open);
    return true;
  }

  function set(next, { announce = false } = {}) {
    enabled = next;
    toggle.setAttribute('aria-pressed', String(enabled));
    toggle.title = enabled ? 'Stop grouping pins into clusters' : 'Group nearby pins into clusters';
    if (enabled) engage();
    else disengage();
    if (announce) {
      savePreference(enabled);
      notify(enabled ? `Clusters on: pins group when more than ${clusterThreshold} are in view` : 'Clusters off: every pin is drawn');
    }
  }

  map.on('moveend', scheduleUpdate);
  map.on('zoomstart', () => {
    unspiderfy();
    finishTweens();
  });
  map.on('click', unspiderfy);
  toggle.addEventListener('click', () => set(!enabled, { announce: true }));
  set(enabled);

  return { refresh, reveal, get enabled() { return enabled; } };
}
