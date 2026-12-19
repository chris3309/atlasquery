// Small pop-up menus built on <details>: the Map tools menu beside the map buttons and the Export menu above
// the results. A closed <details> still keeps its buttons in the page (not [hidden]), so the command palette
// and keyboard shortcuts that click them keep working. The tool modules wire the buttons by id as before;
// this file only opens and closes the menus and counts the tools that are on.

// Tools that show something on the map while on. Display preferences (clusters, cinematic camera, radar
// sweep) are settings rather than tools, so they do not count.
export const countedTools = [
  'goto-toggle', 'compare-toggle', 'timeline-toggle', 'terrain-3d-toggle', 'fire-toggle',
  'measure-toggle', 'sight-toggle', 'skyline-toggle', 'sun-toggle', 'heat-toggle'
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

// Wires a <details> menu: a click outside or Escape closes it, and choosing an item closes it. While the
// menu is closed its items are not rendered and cannot take focus, so a tool that hands focus back to its
// button (after closing its panel, say) gives it to the menu's summary instead of losing it.
export function createDisclosureMenu({ details, items = [], onOpen = () => {} }) {
  const summary = details.querySelector('summary');
  const close = (focus = false) => {
    if (!details.open) return;
    details.open = false;
    if (focus) summary.focus({ preventScroll: true });
  };
  for (const item of items) {
    const ownFocus = item.focus;
    item.focus = function focus(options) {
      if (details.open) return ownFocus.call(this, options);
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
  details.addEventListener('toggle', () => {
    if (details.open) onOpen();
  });
  document.addEventListener('pointerdown', event => {
    if (details.open && !details.contains(event.target)) close(false);
  });
  details.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !details.open) return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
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
