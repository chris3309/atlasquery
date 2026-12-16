// Encodes the query and map view in the URL hash, so a copied link reopens the same search.
// The hash never reaches the server, and a shared query is loaded for review, not run.
const maxQueryLength = 30000;
// A map field is a plain decimal number. Number('') and Number(' ') are 0, so a blank field would
// otherwise move the view to 0° latitude or longitude.
const decimal = /^-?\d+(\.\d+)?$/;

export function buildShareHash(source, { lat, lng, zoom }) {
  const params = new URLSearchParams();
  params.set('q', source);
  params.set('map', [Math.round(zoom), lat.toFixed(5), lng.toFixed(5)].join('/'));
  return '#' + params.toString();
}

export function parseShareHash(hash) {
  if (typeof hash !== 'string' || !hash.startsWith('#')) return null;
  const params = new URLSearchParams(hash.slice(1));
  const source = params.get('q');
  if (!source?.trim() || source.length > maxQueryLength) return null;
  const parts = (params.get('map') || '').split('/');
  const [zoom, lat, lng] = parts.length === 3 && parts.every(part => decimal.test(part)) ? parts.map(Number) : [];
  const view = Number.isInteger(zoom) && zoom >= 2 && zoom <= 19 &&
    Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180
    ? { lat, lng, zoom } : null;
  return { query: source, view };
}
