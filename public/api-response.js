// The server's own refusals carry a message worth showing: a prompt or photo it can't take (400),
// a request from outside the workspace (403), an answer it couldn't use (422) and its rate limit (429),
// which says how long to wait. Any other failure reads as the provider being unavailable.
const shownStatuses = [400, 403, 422, 429];
const unavailable = 'The AI provider is unavailable. Try again shortly.';

// A proxy or platform error page is HTML, not JSON, so it becomes the usual "unavailable" message
// rather than a raw "Unexpected token" error.
async function readApiResponse(response, field) {
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.[field]) {
    const shown = shownStatuses.includes(response.status) && typeof result?.error === 'string' && result.error;
    throw new Error(shown || unavailable);
  }
  return result[field];
}

// Reads the generation endpoint's answer.
export function readGenerateResponse(response) {
  return readApiResponse(response, 'intent');
}

// Reads the photo endpoint's answer.
export function readPhotoResponse(response) {
  return readApiResponse(response, 'analysis');
}
