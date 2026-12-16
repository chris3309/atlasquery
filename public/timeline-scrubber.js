// Map wiring for the timeline scrubber along the bottom of the map. It reads and sets the time machine's own
// mode and date fields, so the sidebar controls and the timeline always show the same date. Positions, ticks,
// snapping and key steps live in timeline.js.
import { dayNumber, dayToFraction, fractionToDay, keyStep, localDay, pixelsToDays, readDay, releaseTicks, snapDay, timelineStart, timelineStartsOpen, timelineValueText, yearTicks } from './timeline.js';
import { releaseForDay } from './wayback.js';

const storageKey = 'atlas-query-timeline-v1';
// A click within this many pixels of a Wayback mark lands on that release.
const snapPixels = 4;
// A press that moves less than this is a click rather than a drag.
const dragPixels = 4;
// Keyboard moves wait this long after the last key before setting the date, so holding an arrow key
// doesn't reload imagery for every day it passes.
const keyDelay = 420;

export function createTimeline({ root, toggle, mode, date, onChange, releases = () => null, loadReleases = async () => null, formatDay = day => day }) {
  const part = name => root.querySelector(`[data-timeline="${name}"]`);
  const track = part('track');
  const playhead = part('playhead');
  const years = part('years');
  const releaseLane = part('releases');
  const bubbleDate = part('bubble-date');
  const bubbleNote = part('bubble-note');
  const ghost = part('ghost');
  const ghostLabel = part('ghost-label');
  const now = part('now');
  const tag = part('tag');
  const readout = part('date');
  const mapPanel = root.parentElement;

  let pending = null;
  let drag = null;
  let keyTimer = null;
  let releaseDays = [];
  let shownReleases = null;
  let releaseRequest = null;
  let open = false;

  const end = () => localDay();
  const locked = () => mode.disabled;
  const activeDay = () => mode.value === 'now' ? null : readDay(date.value);
  const shownDay = () => pending ?? activeDay() ?? end();

  function setPosition(property, day) {
    track.style.setProperty(property, String(dayToFraction(day, timelineStart, end())));
  }

  function dayAt(clientX) {
    const box = track.getBoundingClientRect();
    return fractionToDay(box.width ? (clientX - box.left) / box.width : 1, timelineStart, end());
  }

  function snapAt(clientX) {
    const width = track.getBoundingClientRect().width;
    return snapDay(dayAt(clientX), releaseDays, pixelsToDays(snapPixels, width, timelineStart, end()));
  }

  // The newest Wayback release on or before a day, the one "Follow time machine" would show for it.
  function releaseNote(day) {
    const list = releases();
    const release = list?.length ? releaseForDay(list, day) : null;
    return release && release.day <= day ? `Wayback imagery · ${formatDay(release.day)}` : '';
  }

  function render() {
    const day = shownDay();
    const live = mode.value === 'now' && !pending;
    // While previewing from Today's map, the date will apply as "As of a past date".
    const state = live ? 'now' : pending && mode.value === 'now' ? 'asof' : mode.value;
    root.classList.toggle('is-now', live);
    root.classList.toggle('is-asof', state === 'asof');
    root.classList.toggle('is-since', state === 'since');
    root.classList.toggle('is-locked', locked());
    setPosition('--pos', day);

    tag.textContent = live ? 'Now' : state === 'since' ? 'Since' : 'As of';
    readout.textContent = live ? 'Today’s map' : !pending && !activeDay() ? 'Pick a date' : formatDay(day);
    now.setAttribute('aria-pressed', String(mode.value === 'now'));
    now.disabled = locked();

    playhead.setAttribute('aria-valuemax', String(dayNumber(end()) - dayNumber(timelineStart)));
    playhead.setAttribute('aria-valuenow', String(dayNumber(day) - dayNumber(timelineStart)));
    playhead.setAttribute('aria-valuetext', timelineValueText(state, live ? null : day, formatDay));
    playhead.setAttribute('aria-disabled', String(locked()));
    playhead.title = locked() ? (mode.closest('.time-machine')?.title || 'The time machine is unavailable while a query runs.') : '';

    bubbleDate.textContent = formatDay(day);
    bubbleNote.textContent = releaseNote(day);
    renderReleases();
  }

  function renderYears() {
    const width = track.getBoundingClientRect().width;
    const ticks = yearTicks(timelineStart, end(), { width });
    years.replaceChildren(...ticks.map(tick => {
      const mark = document.createElement('span');
      mark.className = tick.label ? 'timeline-year is-labeled' : 'timeline-year';
      mark.style.setProperty('--at', String(tick.fraction));
      if (tick.label) mark.textContent = String(tick.year);
      return mark;
    }));
  }

  // Draws a mark for each Wayback release once the list has loaded, and brightens the release that the
  // "Follow time machine" imagery setting shows for the current date.
  function renderReleases() {
    const list = releases();
    if (!list?.length) return;
    if (shownReleases !== list) {
      shownReleases = list;
      const ticks = releaseTicks(list, timelineStart, end());
      releaseDays = ticks.map(tick => tick.day);
      releaseLane.replaceChildren(...ticks.map(tick => {
        const mark = document.createElement('span');
        mark.className = 'timeline-release';
        mark.dataset.day = tick.day;
        mark.style.setProperty('--at', String(tick.fraction));
        return mark;
      }));
      root.classList.add('has-releases');
    }
    const current = releaseForDay(list, activeDay())?.day;
    for (const mark of releaseLane.children) mark.classList.toggle('is-current', mark.dataset.day === current);
  }

  // The release list is fetched the first time someone points at or focuses the timeline, unless the
  // Wayback basemap or an imagery history has loaded it already.
  function requestReleases() {
    if (releases()?.length || releaseRequest) return;
    releaseRequest = Promise.resolve(loadReleases()).then(() => {
      root.removeAttribute('title');
      render();
    }, () => {
      releaseRequest = null;
      root.title = 'Wayback release marks are unavailable right now.';
    });
  }

  function preview(day) {
    pending = day;
    root.classList.add('is-scrubbing');
    render();
  }

  function clearPreview() {
    clearTimeout(keyTimer);
    keyTimer = null;
    pending = null;
    root.classList.remove('is-scrubbing', 'is-keying');
    render();
  }

  // Sets the time machine date. From Today's map it switches to "As of a past date"; "Changes since a date"
  // keeps its mode. Queries are not run.
  function commit(day) {
    clearTimeout(keyTimer);
    keyTimer = null;
    pending = null;
    root.classList.remove('is-scrubbing', 'is-keying');
    if (locked() || !day) return render();
    const changed = mode.value === 'now' || date.value !== day;
    if (mode.value === 'now') mode.value = 'asof';
    date.value = day;
    if (changed) onChange();
    else render();
  }

  function backToNow() {
    clearPreview();
    if (locked() || mode.value === 'now') return;
    mode.value = 'now';
    onChange();
  }

  track.addEventListener('pointerdown', event => {
    if (locked() || event.button !== 0 || drag) return;
    event.preventDefault();
    clearTimeout(keyTimer);
    track.setPointerCapture(event.pointerId);
    // Grabbing the handle itself leaves the date alone until the pointer moves; a press on the track jumps there.
    const onHandle = playhead.contains(event.target);
    drag = { id: event.pointerId, x: event.clientX, moved: false, onHandle };
    root.classList.add('is-pressing');
    playhead.focus({ preventScroll: true });
    preview(onHandle ? shownDay() : dayAt(event.clientX));
  });
  track.addEventListener('pointermove', event => {
    if (!drag) {
      if (event.pointerType === 'mouse' && !locked()) showGhost(event.clientX);
      return;
    }
    if (event.pointerId !== drag.id) return;
    if (!drag.moved && Math.abs(event.clientX - drag.x) > dragPixels) {
      drag.moved = true;
      // Once the press becomes a drag, the playhead follows the pointer without gliding.
      root.classList.add('is-dragging');
    }
    if (drag.moved || !drag.onHandle) preview(drag.moved ? dayAt(event.clientX) : snapAt(event.clientX));
  });
  track.addEventListener('pointerup', event => {
    if (!drag || event.pointerId !== drag.id) return;
    const { moved, onHandle } = drag;
    const day = moved ? dayAt(event.clientX) : snapAt(event.clientX);
    endDrag();
    if (!moved && onHandle) clearPreview();
    else commit(day);
  });
  track.addEventListener('pointercancel', () => {
    endDrag();
    clearPreview();
  });
  track.addEventListener('lostpointercapture', () => {
    if (!drag) return;
    endDrag();
    clearPreview();
  });
  track.addEventListener('pointerleave', () => track.classList.remove('is-hovering'));

  function endDrag() {
    if (drag && track.hasPointerCapture(drag.id)) track.releasePointerCapture(drag.id);
    drag = null;
    root.classList.remove('is-pressing', 'is-dragging');
  }

  // A faint line under the mouse with the day a click would pick, snapped to a nearby Wayback release.
  function showGhost(clientX) {
    const day = snapAt(clientX);
    setPosition('--ghost', day);
    ghostLabel.textContent = releaseDays.includes(day) ? `Wayback ${formatDay(day)}` : formatDay(day);
    ghost.classList.toggle('is-snapped', releaseDays.includes(day));
    track.classList.add('is-hovering');
  }

  playhead.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (pending || drag)) {
      event.preventDefault();
      endDrag();
      clearPreview();
      return;
    }
    if (locked() || event.altKey || event.ctrlKey || event.metaKey) return;
    const from = shownDay();
    const next = keyStep(event.key, from, timelineStart, end());
    if (next == null) return;
    event.preventDefault();
    if (next === from && (pending || mode.value === 'now' || next === activeDay())) return;
    root.classList.add('is-keying');
    preview(next);
    clearTimeout(keyTimer);
    keyTimer = setTimeout(() => commit(pending), keyDelay);
  });
  playhead.addEventListener('blur', () => {
    if (keyTimer) commit(pending);
  });

  now.addEventListener('click', backToNow);
  part('hide').addEventListener('click', () => {
    setOpen(false, true);
    toggle.focus();
  });
  toggle.addEventListener('click', () => setOpen(!open, true));
  root.addEventListener('pointerenter', requestReleases);
  root.addEventListener('focusin', requestReleases);

  function setOpen(next, remember) {
    open = next;
    root.hidden = !open;
    toggle.setAttribute('aria-pressed', String(open));
    mapPanel.classList.toggle('timeline-open', open);
    if (remember) {
      try {
        localStorage.setItem(storageKey, open ? 'open' : 'closed');
      } catch {
        // Private browsing can refuse storage; the timeline still works for this visit.
      }
    }
    if (open) {
      renderYears();
      render();
    }
  }

  // Query buttons turn the time machine fields off while a query runs and for Whole world search.
  new MutationObserver(() => render()).observe(mode, { attributes: true, attributeFilter: ['disabled'] });
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => open && renderYears()).observe(track);

  let stored = null;
  try {
    stored = localStorage.getItem(storageKey);
  } catch {
    stored = null;
  }
  setOpen(timelineStartsOpen(stored, { width: mapPanel.clientWidth, height: mapPanel.clientHeight }), false);

  // Called whenever the time machine mode or date changes, from the sidebar, a photo or the timeline itself.
  return {
    refresh() {
      if (!drag) {
        clearTimeout(keyTimer);
        keyTimer = null;
        pending = null;
      }
      root.classList.toggle('is-scrubbing', Boolean(pending));
      if (!pending) root.classList.remove('is-keying');
      if (open) render();
    }
  };
}
