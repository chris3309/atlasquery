import {
  advanceConsole, analysisCards, consoleStatus, effectsKey, effectsPreference, formatElapsed, idleConsole,
  metadataNote, stageRows, staggerDelay
} from './photo-console.js';

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content != null) node.textContent = content;
  return node;
}

function readEffects() {
  try {
    return effectsPreference(localStorage.getItem(effectsKey));
  } catch {
    return false;
  }
}

// Replays a CSS entrance on a container: the class comes off, a reflow, and back on.
function replay(node, className) {
  node.classList.remove(className);
  void node.offsetWidth;
  node.classList.add(className);
}

// The analysis console around Where was this taken?: the scan overlay on the photo, the stage list and
// status while a photo is analyzed, the amber error card, and the result cards in the clue panel.
export function createPhotoConsole(root = document) {
  const byId = id => root.getElementById(id);
  const input = byId('photo-input');
  const panel = byId('photo-console');
  const stages = byId('photo-stages');
  const status = byId('photo-console-status');
  const failure = byId('photo-console-error');
  const effects = byId('photo-fx');
  let state = idleConsole;
  let metadata = null;
  let startedAt = 0;
  let endedAt = 0;
  let timer = 0;

  function setEffects(on) {
    document.documentElement.dataset.photoFx = on ? 'on' : 'off';
    effects.setAttribute('aria-pressed', String(on));
  }

  setEffects(readEffects());
  effects.addEventListener('click', () => {
    const on = effects.getAttribute('aria-pressed') !== 'true';
    setEffects(on);
    try { localStorage.setItem(effectsKey, on ? 'on' : 'off'); } catch {}
  });

  function elapsed() {
    return formatElapsed((endedAt || Date.now()) - startedAt);
  }

  function render() {
    panel.hidden = state.phase === 'idle';
    input.classList.toggle('is-analyzing', state.phase === 'request' || state.phase === 'plotting');
    input.classList.toggle('is-analyzed', state.phase === 'done');
    stages.replaceChildren(...stageRows(state).map(row => {
      const item = element('li', 'photo-stage');
      item.dataset.state = row.state;
      if (row.state === 'active') item.setAttribute('aria-current', 'step');
      const note = row.id === 'metadata' && row.state === 'done' ? metadataNote(metadata)
        : row.id === 'waiting' && row.state !== 'pending' ? elapsed() : '';
      item.append(element('span', 'photo-stage-mark'), element('span', 'photo-stage-label', row.label),
        element('span', 'photo-stage-note', note));
      return item;
    }));
    const text = consoleStatus(state);
    if (status.textContent !== text) status.textContent = text;
  }

  // Only the elapsed time changes each second, so only the waiting row's note is rewritten.
  function tick() {
    const note = stages.querySelector('.photo-stage:nth-child(3) .photo-stage-note');
    if (note) note.textContent = elapsed();
  }

  function stopClock() {
    clearInterval(timer);
    timer = 0;
    if (!endedAt) endedAt = Date.now();
  }

  function move(event) {
    const next = advanceConsole(state, event);
    if (next === state) return;
    state = next;
    if (state.phase !== 'request' && state.phase !== 'plotting') stopClock();
    render();
  }

  return {
    // The request is about to go out. The photo's metadata was read when it was added.
    start(photoMetadata) {
      metadata = photoMetadata ?? null;
      failure.hidden = true;
      startedAt = Date.now();
      endedAt = 0;
      clearInterval(timer);
      state = idleConsole;
      move('request');
      timer = setInterval(tick, 1000);
    },
    // The model's answer arrived.
    response() {
      endedAt = Date.now();
      move('response');
    },
    plotted() {
      move('plotted');
    },
    fail(title, message) {
      move('error');
      if (state.phase !== 'error') return;
      failure.replaceChildren(element('strong', null, title), element('span', null, message));
      failure.hidden = false;
    },
    reset() {
      stopClock();
      state = idleConsole;
      failure.hidden = true;
      failure.replaceChildren();
      render();
    },
    // Fills the clue panel's result cards, or hides them for null.
    showResult(analysis, onAlternative) {
      const view = byId('region-guess');
      const cards = analysisCards(analysis);
      view.hidden = !analysis || (!cards.region && !cards.evidence.length);
      if (view.hidden) return;
      const { region } = cards;
      byId('region-name').textContent = region?.title ?? 'No region estimate';
      const confidence = byId('region-confidence');
      confidence.textContent = region?.meter?.label ?? '';
      confidence.dataset.level = region?.meter?.level ?? '';
      const meter = byId('region-meter');
      meter.hidden = !region?.meter;
      meter.dataset.level = region?.meter?.level ?? '';
      meter.style.setProperty('--fill', `${region?.meter?.width ?? 0}%`);
      byId('region-detail').replaceChildren(...(region
        ? [element('span', null, region.coordinates), element('span', null, region.radius)] : []));
      byId('region-evidence').replaceChildren(...cards.evidence.map((card, index) => {
        const item = element('li', 'evidence-card');
        item.style.setProperty('--delay', `${staggerDelay(index + 1)}ms`);
        item.append(element('span', 'evidence-tag', card.tag), element('span', 'evidence-text', card.text));
        return item;
      }));
      const alternatives = byId('region-alternatives');
      alternatives.replaceChildren();
      if (cards.alternatives.length) {
        alternatives.append(element('p', 'region-label', 'Also possible · most likely first'));
        cards.alternatives.forEach((card, index) => {
          const button = element('button', 'alt-card');
          button.type = 'button';
          button.title = `Move the map to ${card.title}`;
          button.style.setProperty('--delay', `${staggerDelay(cards.evidence.length + index + 1)}ms`);
          const body = element('span', 'alt-body');
          body.append(element('strong', null, card.title), element('small', null, `${card.coordinates} · ${card.radius}`));
          button.append(element('span', 'alt-rank', card.tag), body);
          button.addEventListener('click', () => onAlternative(card.location));
          alternatives.append(button);
        });
      }
      byId('region-evidence-head').hidden = !cards.evidence.length;
      byId('region-show').hidden = !region;
      replay(view, 'is-revealing');
    }
  };
}
