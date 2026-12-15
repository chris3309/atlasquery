// Where the map opens, and where the fit button goes when there are no results.
// A shared link's own map view still wins when the app opens from one.
export const home = { center: [38.627, -90.1994], zoom: 12, label: 'St. Louis, MO' };

// Whether a map center is close enough to home for the map label to name the city.
export function isNearHome(lat, lng) {
  return Math.abs(lat - home.center[0]) < 0.1 && Math.abs(lng - home.center[1]) < 0.13;
}
