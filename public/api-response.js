// Reads the generation endpoint's answer. A proxy or platform error page is HTML, not JSON,
// so it becomes the usual "unavailable" message rather than a raw "Unexpected token" error.
export async function readGenerateResponse(response) {
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.intent) {
    throw new Error(response.status === 422 && result?.error ? result.error : 'The AI provider is unavailable. Try again shortly.');
  }
  return result.intent;
}
