import { anySignal } from './signals.js';

export class OverpassDeliveryError extends Error {
  // reason is a short phrase for the list of servers tried, such as "busy (HTTP 502)".
  constructor(message, retryable = false, serverFault = false, reason = '') {
    super(message);
    this.retryable = retryable;
    this.serverFault = serverFault;
    this.reason = reason;
  }
}

const globalServer = 'https://overpass.private.coffee/api/interpreter';
const regionOrigin = 'https://ovp.dresel.systems';
// The main Overpass API instance keeps OpenStreetMap history, which time machine searches need.
// It is also the server overpass-turbo.eu uses by default, so Automatic falls back to it last.
export const historyServer = 'https://overpass-api.de/api/interpreter';
export const overpassServers = {
  auto: { label: 'Automatic' },
  global: { label: 'Global · Private.coffee', url: globalServer },
  north: { label: 'North America · Dresel', url: regionOrigin + '/api-na/interpreter' },
  central: { label: 'Central America · Dresel', url: regionOrigin + '/api-ca/interpreter' },
  south: { label: 'South America · Dresel', url: regionOrigin + '/api-sa/interpreter' },
  europe: { label: 'Europe · Dresel', url: regionOrigin + '/api/interpreter' },
  asia: { label: 'Asia · Dresel', url: regionOrigin + '/api-as/interpreter' },
  africa: { label: 'Africa · Dresel', url: regionOrigin + '/api-af/interpreter' },
  oceania: { label: 'Oceania · Dresel', url: regionOrigin + '/api-oc/interpreter' },
  history: { label: 'Full history · overpass-api.de', url: historyServer }
};

// An Overpass instance whose dispatcher or database is down answers every query with an error such as
// "runtime error: open64: 2 No such file or directory /opt/osm/db//osm3s_osm_base Unix_Socket::7".
// The query is fine, and another instance can run it.
export function isServerFault(text) {
  return /\b(?:open64|Unix_Socket|Dispatcher_(?:Client|Stub)|osm3s_\w*osm_base|No such file or directory|Connection refused)\b/i.test(String(text ?? ''));
}

export function regionalEndpoint(bounds) {
  if (!bounds) return null;
  const [south, west, north, east] = bounds;
  return south >= 25 && north <= 73 && west >= -168 && east <= -52 && west < east ? overpassServers.north.url : null;
}

// Servers to try in order. A server picked by hand is used alone. Automatic tries the regional
// server for North American bounds, then the global server, then overpass-api.de. Time machine
// searches need history, which only overpass-api.de keeps.
export function endpointOrder({ choice = 'auto', bounds = null, history = false } = {}) {
  const picked = overpassServers[choice]?.url;
  if (picked) return [picked];
  if (history) return [historyServer];
  return [...new Set([regionalEndpoint(bounds), globalServer, historyServer].filter(Boolean))];
}

export function serverName(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return String(url);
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
    throw new OverpassDeliveryError('Overpass is rate limiting requests.' + timing, true, false, 'rate limited (HTTP 429)');
  }
  if (response.ok && response.headers.get('Content-Type')?.includes('json')) {
    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      if (error.name === 'AbortError' || error.name === 'TimeoutError') throw error;
      throw new OverpassDeliveryError('Overpass returned unreadable JSON.', true, false, 'sent unreadable JSON');
    }
    const detail = typeof payload?.remark === 'string' ? payload.remark.slice(0, 350) : '';
    const elements = Array.isArray(payload?.elements) ? payload.elements : null;
    // With [out:json], a server whose database is down answers HTTP 200 with no elements and the
    // error in "remark". Treat that as a server failure so the next server gets the query.
    if (!elements?.length && isServerFault(detail)) throw serverFault(detail);
    if (!elements) {
      throw new OverpassDeliveryError(detail ? `Overpass did not complete the query. ${detail}` : 'Overpass returned an unexpected JSON response.');
    }
    return payload;
  }

  const detail = await diagnostic(response);
  if (/\b(?:parse|static) error/i.test(detail)) throw new OverpassDeliveryError(`Overpass rejected the query. ${detail}`);
  if (isServerFault(detail)) throw serverFault(detail);
  if (response.status === 400) throw new OverpassDeliveryError('Overpass rejected the request (HTTP 400).');
  if (response.status === 504) throw new OverpassDeliveryError('The Overpass server timed out. Try a smaller area or try again later.', true, false, 'busy or timed out (HTTP 504)');
  if (detail) throw new OverpassDeliveryError(`Overpass did not complete the query. ${detail}`, /timed out/i.test(detail), false, 'timed out');
  // overpass-api.de answers 502 when it is at capacity and 503 when a backend is down.
  if ([502, 503].includes(response.status)) {
    throw new OverpassDeliveryError(`The Overpass server is temporarily unavailable (HTTP ${response.status}).`, true, false, `busy or unavailable (HTTP ${response.status})`);
  }
  // Each instance blocks clients by its own rules (overpass-api.de answers 406), so another may still answer.
  if ([403, 406].includes(response.status)) {
    throw new OverpassDeliveryError(`The Overpass server refused the request (HTTP ${response.status}).`, true, false, `refused the request (HTTP ${response.status})`);
  }
  if (response.ok) throw new OverpassDeliveryError('Overpass returned a non-JSON response. Try again or choose another server.', true, false, 'sent a page that is not JSON');
  throw new OverpassDeliveryError(`Overpass returned HTTP ${response.status}.`);
}

function serverFault(detail) {
  return new OverpassDeliveryError(`The Overpass server could not reach its map database, so it ran no query. ${detail}`, true, true, 'its map database is unavailable');
}

function failureReason(error) {
  if (error.reason) return error.reason;
  if (error.name === 'TimeoutError') return 'took too long to answer';
  if (error instanceof TypeError) return 'could not be reached';
  return 'failed';
}

// Busy, unavailable and unreachable servers often answer a few seconds later. A server whose database
// is down, or one that took the whole per-server timeout, is not asked again.
function worthRetrying(error) {
  if (error.serverFault || error.name === 'TimeoutError') return false;
  return error instanceof TypeError || /HTTP (?:429|502|503|504)/.test(error.reason ?? '');
}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => {
    clearTimeout(timer);
    reject(signal.reason);
  }, { once: true });
});

// Sends the query to each server in turn until one answers. A server error, rate limit, refusal, network
// failure or per-server timeout moves on to the next server. Query errors and the user's cancel stop at once.
// When every server fails and some were only busy, those are asked once more after retryDelay.
export async function requestOverpass(query, endpoints, {
  signal, serverTimeout = 30000, fetchImpl = fetch, onFallback, onRetry, retryDelay = 5000, sleep = wait
} = {}) {
  const failures = new Map();
  const attempt = async url => {
    const response = await fetchImpl(url, {
      method: 'POST',
      body: new URLSearchParams({ data: query }),
      signal: endpoints.length > 1 ? anySignal([signal, AbortSignal.timeout(serverTimeout)].filter(Boolean)) : signal
    });
    return readOverpassResponse(response);
  };
  const pass = async (urls, announce) => {
    for (const [index, url] of urls.entries()) {
      try {
        return { result: await attempt(url) };
      } catch (error) {
        const retryable = error.retryable || error.name === 'TimeoutError' || error instanceof TypeError;
        if (signal?.aborted || !retryable) throw error;
        failures.set(url, error);
        if (announce && index < urls.length - 1) onFallback?.(urls[index + 1], url, error);
      }
    }
    return null;
  };

  const first = await pass(endpoints, true);
  if (first) return first.result;
  const again = endpoints.filter(url => worthRetrying(failures.get(url)));
  if (again.length) {
    onRetry?.(retryDelay, again);
    await sleep(retryDelay, signal);
    const second = await pass(again, false);
    if (second) return second.result;
  }

  if (endpoints.length === 1) {
    const error = failures.get(endpoints[0]);
    error.server = serverName(endpoints[0]);
    throw error;
  }
  const list = endpoints.map(url => `${serverName(url)} ${failureReason(failures.get(url))}`).join('; ');
  const error = new OverpassDeliveryError(`No Overpass server could run the query. Tried ${endpoints.length}: ${list}.`, false, true);
  error.failures = endpoints.map(url => ({ server: serverName(url), error: failures.get(url) }));
  throw error;
}
