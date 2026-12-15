// Builds a link that opens the current query and map view in Overpass Turbo (overpass-turbo.eu).
// Turbo expands {{bbox}} itself, so the query is passed as written and is not run until the user runs it there.
export const turboOrigin = 'https://overpass-turbo.eu/';

export function turboUrl(source, view) {
  const url = new URL(turboOrigin);
  url.searchParams.set('Q', source);
  if (view && [view.lat, view.lng, view.zoom].every(Number.isFinite)) {
    url.searchParams.set('C', [view.lat.toFixed(5), view.lng.toFixed(5), Math.round(view.zoom)].join(';'));
  }
  return url.href;
}
