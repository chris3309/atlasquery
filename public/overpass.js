export class OverpassDeliveryError extends Error {
  constructor(message, retryable = false) {
    super(message);
    this.retryable = retryable;
  }
}

async function diagnostic(response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (text.length < 8192) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value.subarray(0, 8192 - text.length), { stream: true });
    }
  } finally {
    // Stop reading a long HTML error page once we have its opening diagnostic.
    reader.cancel().catch(() => {});
  }
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };
  const plain = text.replace(/<[^>]*>/g, ' ').replace(/&([a-z]+|#39);/gi, (match, name) => entities[name] ?? match);
  const message = plain.replace(/\s+/g, ' ').match(
    /(?:line\s+\d+\s*:\s*)?(?:parse|static|runtime) error\s*:\s*.+?(?=\s+(?:line\s+\d+\s*:|(?:parse|static|runtime) error\s*:)|$)/i
  );
  return message?.[0].trim().slice(0, 350) ?? '';
}

export async function readOverpassResponse(response) {
  if (response.status === 429) {
    const retry = response.headers.get('Retry-After');
    const seconds = /^\d+$/.test(retry ?? '') ? Number(retry) : Math.ceil((Date.parse(retry) - Date.now()) / 1000);
    const timing = Number.isFinite(seconds) && seconds > 0 ? ` Retry in ${seconds} seconds.` : ' Try again later.';
    throw new OverpassDeliveryError('Overpass is rate limiting requests.' + timing);
  }
  if (response.ok && response.headers.get('Content-Type')?.includes('json')) {
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      if (error.name === 'AbortError' || error.name === 'TimeoutError') throw error;
      throw new OverpassDeliveryError('Overpass returned unreadable JSON.', true);
    }
    if (!Array.isArray(payload?.elements)) {
      const detail = typeof payload?.remark === 'string' ? payload.remark.slice(0, 350) : '';
      throw new OverpassDeliveryError(detail ? `Overpass did not complete the query. ${detail}` : 'Overpass returned an unexpected JSON response.');
    }
    return payload;
  }

  const detail = await diagnostic(response);
  if (/\b(?:parse|static) error/i.test(detail)) throw new OverpassDeliveryError(`Overpass rejected the query. ${detail}`);
  if (response.status === 400) throw new OverpassDeliveryError('Overpass rejected the request (HTTP 400).');
  if (response.status === 504) throw new OverpassDeliveryError('The Overpass server timed out. Try a smaller area or try again later.', true);
  if (detail) throw new OverpassDeliveryError(`Overpass did not complete the query. ${detail}`, /timed out|no such file/i.test(detail));
  if ([502, 503].includes(response.status)) throw new OverpassDeliveryError('The Overpass server is temporarily unavailable.', true);
  if (response.ok) throw new OverpassDeliveryError('Overpass returned a non-JSON response. Try again or choose another server.', true);
  throw new OverpassDeliveryError(`Overpass returned HTTP ${response.status}.`);
}
