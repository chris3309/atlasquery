// Helpers for the map's "Show my location" button.
// The position stays in the browser: it only moves the map and is never sent or stored.

export function zoomForAccuracy(meters) {
  if (!Number.isFinite(meters) || meters <= 0) return 15;
  return Math.min(17, Math.max(10, Math.round(16 - Math.log2(Math.max(meters, 25) / 50))));
}

export function locateErrorMessage(code) {
  if (code === 1) return 'Location access is blocked. Allow it in your browser settings to use this button.';
  if (code === 3) return 'Finding your location took too long. Try again.';
  if (code === 0) return 'This browser cannot share its location.';
  return 'Your location is unavailable right now.';
}
