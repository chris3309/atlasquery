// Words for the results table when it has no rows to show, so the empty table says why and what to try.
// action names a button the table offers: 'clear-filter' clears the results filter, 'zoom-out' zooms the map out one step.
const filterPreview = 40;

export function emptyState({ filter = '', loaded = true, running = false, viewScoped = true } = {}) {
  const text = String(filter).trim();
  if (text) {
    // Counted in code points, so an emoji is never cut in half into a broken character.
    const characters = Array.from(text);
    const shown = characters.length > filterPreview ? `${characters.slice(0, filterPreview - 1).join('')}…` : text;
    return {
      title: `No results match “${shown}”.`,
      hint: 'Every word must match a name or tag. Try fewer words, or key=* to match any value of a tag.',
      action: 'clear-filter'
    };
  }
  if (running) {
    return { title: 'Searching OpenStreetMap…', hint: 'Matches appear here and on the map when Overpass answers.' };
  }
  if (!loaded) {
    return { title: 'No results yet.', hint: 'Move the map to the area you want, then select Run query.' };
  }
  if (viewScoped) {
    return {
      title: 'No matches in this map area.',
      hint: 'Zoom out or move the map, then select Search this map area. You can also loosen the query’s filters.',
      action: 'zoom-out'
    };
  }
  return { title: 'No matches for this search.', hint: 'Check the place name and the query’s filters, then run it again.' };
}

// A compiled plan searches the map view unless its scope is a named area alone. Its bounds are always set,
// so they can't tell the two apart. A hand-written query searches the view when it uses {{bbox}}.
export function searchesMapView({ planScope = null, usesViewport = false } = {}) {
  return planScope ? planScope !== 'area' : usesViewport;
}
