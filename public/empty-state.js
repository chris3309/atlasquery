// Words for the results table when it has no rows to show, so the empty table says why and what to try.
// action names a button the table offers: 'clear-filter' clears the results filter, 'zoom-out' zooms the map out one step.
const filterPreview = 40;

export function emptyState({ filter = '', loaded = true, running = false, viewScoped = true } = {}) {
  const text = String(filter).trim();
  if (text) {
    const shown = text.length > filterPreview ? `${text.slice(0, filterPreview - 1)}…` : text;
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
