// Small pop-up menus built on <details>: the Map tools menu beside the map buttons and the Export menu above
// the results. A closed <details> still keeps its buttons in the page (not [hidden]), so the command palette
// and keyboard shortcuts that click them keep working. The tool modules wire the buttons by id as before;
// this file only opens and closes the menus and counts the tools that are on.

// Tools that show something on the map while on. Display preferences (clusters, cinematic camera, radar
// sweep) are settings rather than tools, so they do not count.
export const countedTools = [
  'goto-toggle', 'compare-toggle', 'timeline-toggle', 'terrain-3d-toggle', 'fire-toggle',
  'measure-toggle', 'sight-toggle', 'skyline-toggle', 'sun-toggle', 'range-toggle', 'reach-toggle', 'overlay-toggle', 'heat-toggle'
];

// A button is on when aria-pressed or aria-expanded says "true".
export function isOn(attributes) {
  return attributes?.['aria-pressed'] === 'true' || attributes?.['aria-expanded'] === 'true';
}

// How many of the counted tools are on, from a map of button id to its aria attributes.
export function activeCount(states) {
  return countedTools.filter(id => isOn(states?.[id])).length;
}

// The badge text on the Map tools button and the button's accessible name, for a count of tools that are on.
export function toolsSummary(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  return {
    badge: n ? String(n) : '',
    label: n ? `Map tools, ${n} on` : 'Map tools'
  };
}

// The tallest the menu may be, in pixels, for a map panel of `panelHeight`: the panel less a margin above and
// below, but never under 160 px so a short map still shows a few rows (the rest scrolls).
export function menuMaxHeight(panelHeight, margin = 32) {
  const height = Number(panelHeight);
  if (!Number.isFinite(height) || height <= 0) return null;
  return Math.max(160, Math.round(height - margin));
}

// Keyboard and screen-reader support follows the WAI-ARIA menu button pattern. The summary says it opens a
// menu (aria-haspopup, aria-expanded); the items are menu items with tabindex -1, so Tab leaves the menu
// rather than walking through it, and the arrow keys move between them. The functions below are pure and
// tested in Node; createDisclosureMenu wires them to the page.

// Whether the arrow keys may land on an item: a disabled, hidden or aria-disabled item is skipped.
export function isFocusableItem(state) {
  return Boolean(state) && !state.disabled && !state.hidden && state.ariaDisabled !== 'true';
}

// The index focus moves to among `focusable` (one boolean per item) from `current` for a key: ArrowDown and
// ArrowUp step to the next or previous focusable item and wrap around, Home and End jump to the first and
// last. From no item (-1), ArrowDown starts at the top and ArrowUp at the bottom. -1 when nothing can take
// focus or the key does not move.
export function nextMenuIndex(focusable, current, key) {
  const n = focusable?.length ?? 0;
  if (!n || !focusable.some(Boolean)) return -1;
  if (key === 'Home') return focusable.indexOf(true);
  if (key === 'End') return focusable.lastIndexOf(true);
  const step = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0;
  if (!step) return -1;
  let index = Number.isInteger(current) && current >= 0 && current < n ? current : step > 0 ? -1 : n;
  for (let tries = 0; tries < n; tries += 1) {
    index = (index + step + n) % n;
    if (focusable[index]) return index;
  }
  return -1;
}

// The item that takes focus when the menu opens from the keyboard: the checked item when `preferChecked`
// (the Theme menu opens on the current theme), otherwise the first item that can take focus.
export function startMenuIndex(states, { preferChecked = false } = {}) {
  const list = states ?? [];
  if (preferChecked) {
    const checked = list.findIndex(state => isFocusableItem(state) && state.checked);
    if (checked >= 0) return checked;
  }
  return list.findIndex(isFocusableItem);
}

// The role and aria-checked for a menu item, from its aria attributes. A tool that turns on and off (it keeps
// aria-pressed or aria-expanded, which the tool modules, the badge and the styles read) is a menu item
// checkbox whose aria-checked mirrors that state; anything else is a plain menu item.
export function menuItemSemantics(attributes) {
  const toggles = ['aria-pressed', 'aria-expanded'].some(name => attributes?.[name] != null);
  return toggles ? { role: 'menuitemcheckbox', checked: String(isOn(attributes)) } : { role: 'menuitem', checked: null };
}

// What a key does. `onSummary` is true when the key is pressed on the menu's own button. On the button,
// ArrowDown and ArrowUp open the menu on its first or last item (Enter and Space keep the browser's own
// toggle, and the menu then focuses its first item). In the open menu the arrows, Home and End move,
// Escape closes it and returns focus to the button, Tab closes it and moves on, and Shift+Tab closes it
// back onto the button. Keys with Ctrl, Alt or Meta are left alone for shortcuts.
export function menuKeyAction({ key, shiftKey = false, onSummary = false, open = false, modified = false } = {}) {
  if (modified) return null;
  if (onSummary) {
    if (key === 'ArrowDown') return open ? 'first' : 'open-first';
    if (key === 'ArrowUp') return open ? 'last' : 'open-last';
    if (key === 'Escape' && open) return 'close';
    return null;
  }
  if (!open) return null;
  if (key === 'ArrowDown') return 'next';
  if (key === 'ArrowUp') return 'previous';
  if (key === 'Home') return 'first';
  if (key === 'End') return 'last';
  if (key === 'Escape') return 'close';
  if (key === 'Tab') return shiftKey ? 'close' : 'leave';
  return null;
}

function itemState(item) {
  return {
    disabled: Boolean(item.disabled),
    hidden: Boolean(item.hidden || item.closest?.('[hidden]')),
    ariaDisabled: item.getAttribute?.('aria-disabled') ?? null,
    checked: item.getAttribute?.('aria-checked') === 'true'
  };
}

// Pop-up menus close each other and close when the page moves on without them (issue #73): opening one
// closes any other that is open, focus that lands outside an open menu by any route (Tab, the command
// palette, the G shortcut opening Go to) closes it, and Escape closes an open menu wherever focus is. The
// Escape that closes a menu does only that, so a tool panel under it stays open.
const openMenus = new Set();

// What a document-level key or focus event does to an open menu: 'close' for focus landing outside it,
// 'close-escape' for Escape with no modifier (the menu closes and the key stops there), or null. `inside`
// says whether the event's target is in the menu; Escape from inside is the menu's own keydown handler's job.
export function menuDocumentAction({ type, key, inside = false, open = false, modified = false } = {}) {
  if (!open || inside) return null;
  if (type === 'focusin') return 'close';
  if (type === 'keydown' && key === 'Escape' && !modified) return 'close-escape';
  return null;
}

// Links a <details> menu to the others. `close()` shuts it without moving focus. Returns nothing; the
// menu's own wiring still handles its keys and clicks.
export function linkMenu({ details, close }) {
  const entry = { details, close };
  openMenus.add(entry);
  details.addEventListener('toggle', () => {
    if (!details.open) return;
    for (const other of openMenus) if (other !== entry && other.details.open) other.close();
  });
  const handle = event => {
    const action = menuDocumentAction({
      type: event.type,
      key: event.key,
      inside: Boolean(event.target && details.contains(event.target)),
      open: details.open,
      modified: Boolean(event.ctrlKey || event.altKey || event.metaKey)
    });
    if (!action) return;
    close();
    if (action === 'close-escape') {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  document.addEventListener('focusin', handle);
  // Capture, so the Escape is caught before a tool's own Escape handler closes its panel too.
  document.addEventListener('keydown', handle, true);
}

// Wires a <details> menu: a click outside or Escape closes it, and choosing an item closes it. While the
// menu is closed its items are not rendered and cannot take focus, so a tool that hands focus back to its
// button (after closing its panel, say) gives it to the menu's summary instead of losing it.
// Opening it from the keyboard or the command palette (anything but a pointer on the summary) puts focus on
// the first item, or on the checked one with `preferChecked`; a mouse click leaves focus on the summary as
// before. Items that already carry a role (the Theme menu's radios) keep it.
export function createDisclosureMenu({ details, items = [], onOpen = () => {}, preferChecked = false }) {
  const summary = details.querySelector('summary');
  let pointerOpening = false;
  let pending = null;
  const close = (focus = false) => {
    if (!details.open) return;
    details.open = false;
    if (focus) summary.focus({ preventScroll: true });
  };
  const ownFocus = new Map();
  const focusAt = index => {
    const item = items[index];
    if (item && details.open) ownFocus.get(item).call(item);
  };
  const states = () => items.map(itemState);
  const move = (where, current = -1) => {
    const list = states();
    if (where === 'start') return focusAt(startMenuIndex(list, { preferChecked }));
    const key = { first: 'Home', last: 'End', next: 'ArrowDown', previous: 'ArrowUp' }[where];
    focusAt(nextMenuIndex(list.map(isFocusableItem), current, key));
  };
  const syncItem = item => {
    if (item.dataset?.menuRole !== 'auto') return;
    const { checked } = menuItemSemantics({
      'aria-pressed': item.getAttribute('aria-pressed'),
      'aria-expanded': item.getAttribute('aria-expanded')
    });
    if (checked == null) item.removeAttribute('aria-checked');
    else item.setAttribute('aria-checked', checked);
  };
  for (const item of items) {
    if (!item.getAttribute('role')) {
      const { role } = menuItemSemantics({
        'aria-pressed': item.getAttribute('aria-pressed'),
        'aria-expanded': item.getAttribute('aria-expanded')
      });
      item.setAttribute('role', role);
      if (item.dataset) item.dataset.menuRole = 'auto';
    }
    item.setAttribute('tabindex', '-1');
    syncItem(item);
    ownFocus.set(item, item.focus);
    item.focus = function focus(options) {
      if (details.open) return ownFocus.get(item).call(this, options);
      return summary.focus(options);
    };
    item.addEventListener('click', () => {
      close(false);
      // A tool that opens a panel or a box moves focus there; any other leaves it on the closed menu's item,
      // which the browser drops, so it goes back to the summary once every click handler has run.
      setTimeout(() => {
        const active = document.activeElement;
        if (!details.open && (!active || active === document.body || (details.contains(active) && active !== summary))) {
          summary.focus({ preventScroll: true });
        }
      }, 0);
    });
  }
  // The tools set aria-pressed or aria-expanded themselves; aria-checked follows.
  if (typeof MutationObserver === 'function') {
    const observer = new MutationObserver(records => records.forEach(record => syncItem(record.target)));
    for (const item of items) observer.observe(item, { attributes: true, attributeFilter: ['aria-pressed', 'aria-expanded'] });
  }
  summary.setAttribute('aria-haspopup', 'menu');
  summary.setAttribute('aria-expanded', String(Boolean(details.open)));
  summary.addEventListener('pointerdown', () => { pointerOpening = true; });
  details.addEventListener('toggle', () => {
    summary.setAttribute('aria-expanded', String(Boolean(details.open)));
    if (details.open) {
      onOpen();
      if (!pointerOpening) move(pending ?? 'start');
    }
    pointerOpening = false;
    pending = null;
  });
  document.addEventListener('pointerdown', event => {
    if (details.open && !details.contains(event.target)) close(false);
  });
  linkMenu({ details, close: () => close(false) });
  // Focus that leaves the menu for another control (Tab from the summary, a click on a field) closes it.
  details.addEventListener('focusout', event => {
    if (details.open && event.relatedTarget && !details.contains(event.relatedTarget)) close(false);
  });
  details.addEventListener('keydown', event => {
    const onSummary = event.target === summary;
    // A key on the summary is keyboard intent, even after a pointer press that never opened the menu.
    if (onSummary) pointerOpening = false;
    const current = items.indexOf(event.target);
    if (!onSummary && current < 0 && event.key !== 'Escape') return;
    const action = menuKeyAction({
      key: event.key,
      shiftKey: event.shiftKey,
      onSummary,
      open: details.open,
      modified: event.ctrlKey || event.altKey || event.metaKey
    });
    if (!action) return;
    if (action === 'leave') {
      // Let the browser's Tab go on from the summary, past the closed menu, to whatever comes next.
      summary.focus({ preventScroll: true });
      close(false);
      return;
    }
    event.preventDefault();
    if (action === 'close') {
      event.stopPropagation();
      close(true);
    } else if (action === 'open-first' || action === 'open-last') {
      // ArrowDown opens on the first item (the checked one with preferChecked), ArrowUp on the last.
      pending = action === 'open-last' ? 'last' : preferChecked ? 'start' : 'first';
      summary.click();
      // A summary that refuses to open (the Export menu with nothing to export) leaves nothing pending.
      if (!details.open) pending = null;
    } else {
      move(action, current);
    }
  });
  return { close, summary };
}

// The Map tools menu. `panel` is the map panel, whose height limits the menu's height.
export function createMapToolsMenu({ details, panel }) {
  const menu = details.querySelector('[data-map-tools="menu"]');
  const badge = details.querySelector('[data-map-tools="count"]');
  const items = [...menu.querySelectorAll('button')];
  const { summary } = createDisclosureMenu({
    details,
    items,
    onOpen: () => {
      // The menu opens beside the button column with its top level with the column's top, so it has the
      // whole map height to fit in; a short map scrolls it.
      menu.style.top = `${-details.offsetTop}px`;
      const max = menuMaxHeight(panel?.clientHeight);
      menu.style.maxHeight = max ? `${max}px` : '';
    }
  });

  const refresh = () => {
    const states = Object.fromEntries(items.map(item => [item.id, {
      'aria-pressed': item.getAttribute('aria-pressed'),
      'aria-expanded': item.getAttribute('aria-expanded')
    }]));
    const { badge: text, label } = toolsSummary(activeCount(states));
    badge.textContent = text;
    badge.hidden = !text;
    summary.classList.toggle('has-active', Boolean(text));
    summary.setAttribute('aria-label', label);
    summary.title = label;
  };
  new MutationObserver(refresh).observe(menu, { subtree: true, attributes: true, attributeFilter: ['aria-pressed', 'aria-expanded'] });
  refresh();
  return { refresh };
}
