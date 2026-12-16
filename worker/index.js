import { aiInstructions, parsePhotoAnalysis, parseQueryIntent, photoAnalysisSchema, photoInstructions, queryIntentSchema } from '../public/query-plan.js';
import { runWorldSearch } from '../public/world-search.js';

const maxPromptBytes = 4096;
const maxPhotoBytes = 3_000_000;
const photoPattern = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

// Headers for every page and file the Site serves. Map data, tags, photo notes and share links are shown with
// textContent, so these are a second line of defense: scripts only from this Site (MapLibre also starts its
// workers from blob: URLs), no plugins, no <base> rewrites, and no framing by other sites (clickjacking).
// Network reads (tiles, Overpass, GIBS, Wayback) and images are left open, since they come from many hosts.
export const contentSecurityPolicy = [
  "script-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

export const securityHeaders = {
  'Content-Security-Policy': contentSecurityPolicy,
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), payment=(), usb=(), geolocation=(self)',
  'Cross-Origin-Opener-Policy': 'same-origin'
};

function json(value, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

async function readJson(request, limit) {
  if (!request.headers.get('Content-Type')?.startsWith('application/json') || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    return JSON.parse(text + decoder.decode());
  } catch {
    return null;
  }
}

async function readPrompt(request) {
  const { prompt } = await readJson(request, maxPromptBytes) ?? {};
  return typeof prompt === 'string' && prompt.trim() && prompt.length <= 600 ? prompt.trim() : null;
}

async function readPhoto(request) {
  const { image, notes = '' } = await readJson(request, maxPhotoBytes) ?? {};
  if (typeof image !== 'string' || !photoPattern.test(image) || typeof notes !== 'string' || notes.length > 600) return null;
  return { image, notes: notes.trim() };
}

// Cloud generation spends the OpenAI key, so only this workspace's own pages may call it.
// Browsers always send Origin on a POST fetch; a request without it comes from a script, not the app.
export function sameOriginRequest(request) {
  const origin = request.headers.get('Origin');
  const site = request.headers.get('Sec-Fetch-Site');
  return origin === new URL(request.url).origin && (site == null || site === 'same-origin');
}

// A fixed-window limit per client address. Each Worker isolate keeps its own counts, so this
// slows down a runaway page or script rather than enforcing an exact quota.
export function createRateLimiter({ limit, windowMs, maxClients = 5000, now = Date.now }) {
  const windows = new Map();
  return key => {
    const time = now();
    let entry = windows.get(key);
    if (!entry || time - entry.start >= windowMs) {
      windows.delete(key);
      if (windows.size >= maxClients) windows.delete(windows.keys().next().value);
      entry = { start: time, count: 0 };
      windows.set(key, entry);
    }
    entry.count++;
    return entry.count <= limit ? 0 : Math.ceil((entry.start + windowMs - time) / 1000);
  };
}

const limiters = {
  generate: createRateLimiter({ limit: 20, windowMs: 60_000 }),
  photo: createRateLimiter({ limit: 6, windowMs: 60_000 }),
  dem: createRateLimiter({ limit: 600, windowMs: 60_000 }),
  world: createRateLimiter({ limit: 10, windowMs: 60_000 })
};

// A ceiling for all clients together, per isolate, so a script that rotates addresses still can't spend
// the OpenAI key or lean on QLever and the DEM buckets without bound.
const allClients = {
  generate: createRateLimiter({ limit: 60, windowMs: 60_000 }),
  photo: createRateLimiter({ limit: 15, windowMs: 60_000 }),
  dem: createRateLimiter({ limit: 3000, windowMs: 60_000 }),
  world: createRateLimiter({ limit: 30, windowMs: 60_000 })
};

// Only the platform's own client address is trusted. X-Forwarded-For is written by the caller, so a script
// could send a new value with every request and never be limited; without CF-Connecting-IP all callers
// share one count, which is the safe way to fail.
export function clientKey(request) {
  return request.headers.get('CF-Connecting-IP')?.trim() || 'shared';
}

// The wait in seconds before this client may call again: its own limit first, then the shared ceiling.
function waitFor(request, limiter, ceiling) {
  return limiter(clientKey(request)) || ceiling('all');
}

function rejectRequest(request, env, action, name) {
  if (request.method !== 'POST') return json({ error: `Use POST to ${action}.` }, 405);
  if (!env.OPENAI_API_KEY) return json({ error: 'Cloud generation is unavailable.' }, 503);
  if (!sameOriginRequest(request)) return json({ error: 'Requests must come from this workspace.' }, 403);
  const wait = waitFor(request, limiters[name], allClients[name]);
  if (wait) {
    return Response.json({ error: `Too many requests. Try again in ${wait} seconds.` }, {
      status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(wait) }
    });
  }
  return null;
}

async function respond(env, { model, instructions, input, name, schema, maxTokens, timeout, failure }, parse) {
  const apiKey = env.OPENAI_API_KEY;
  try {
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model,
        instructions,
        input,
        max_output_tokens: maxTokens,
        text: { format: { type: 'json_schema', name, schema, strict: true } },
        store: false
      }),
      signal: AbortSignal.timeout(timeout)
    });
    if (!response.ok) return json({ error: 'The AI provider could not complete the request.' }, 502);
    const result = await response.json();
    const reply = (result.output || []).flatMap(output => output.content || [])
      .filter(content => content.type === 'output_text').map(content => content.text).join('\n');
    if (!reply || reply.includes(apiKey)) return json({ error: failure }, 422);
    try {
      const value = parse(reply);
      if (JSON.stringify(value).includes(apiKey)) return json({ error: failure }, 422);
      return json(value);
    } catch (error) {
      return json({ error: error.message }, 422);
    }
  } catch {
    return json({ error: 'The AI provider did not respond.' }, 502);
  }
}

async function generate(request, env) {
  const rejected = rejectRequest(request, env, 'generate a query', 'generate');
  if (rejected) return rejected;
  const prompt = await readPrompt(request);
  if (!prompt) return json({ error: 'Provide a prompt between 1 and 600 characters.' }, 400);
  return respond(env, {
    model: env.OPENAI_MODEL || 'gpt-4.1-mini',
    instructions: aiInstructions,
    input: prompt,
    name: 'atlas_query_intent',
    schema: queryIntentSchema,
    maxTokens: 2600,
    timeout: 22000,
    failure: 'The assistant could not interpret this search.'
  }, reply => ({ intent: parseQueryIntent(reply) }));
}

async function analyzePhoto(request, env) {
  const rejected = rejectRequest(request, env, 'analyze a photo', 'photo');
  if (rejected) return rejected;
  const photo = await readPhoto(request);
  if (!photo) return json({ error: 'Provide a JPEG, PNG, or WebP photo under 2 MB and notes up to 600 characters.' }, 400);
  return respond(env, {
    model: env.OPENAI_PHOTO_MODEL || env.OPENAI_MODEL || 'gpt-4.1-mini',
    instructions: photoInstructions,
    input: [{
      role: 'user',
      content: [
        { type: 'input_text', text: photo.notes ? `Investigator notes: ${photo.notes}` : 'No investigator notes.' },
        { type: 'input_image', image_url: photo.image, detail: 'high' }
      ]
    }],
    name: 'atlas_photo_analysis',
    schema: photoAnalysisSchema,
    maxTokens: 8000,
    timeout: 55000,
    failure: 'The assistant could not analyze this photo.'
  }, reply => ({ analysis: parsePhotoAnalysis(reply) }));
}

// The Copernicus DEM buckets allow no browser reads (no CORS), so line of sight reads their files through here.
// Only byte ranges of the DEM's own tile files can be requested, so this is not an open proxy.
const demPath = /^\/api\/dem\/(Copernicus_DSM_COG_(10|30)_[NS]\d{2}_00_[EW]\d{3}_00_DEM)\.tif$/;
const maxDemRange = 8 * 1024 * 1024;

export function demSourceUrl(pathname) {
  const match = demPath.exec(pathname);
  if (!match) return null;
  const [, name, arcSeconds] = match;
  return `https://copernicus-dem-${arcSeconds === '10' ? '30m' : '90m'}.s3.amazonaws.com/${name}/${name}.tif`;
}

function plain(message, status, headers = {}) {
  return new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });
}

async function readDem(request) {
  if (!['GET', 'HEAD'].includes(request.method)) return plain('Use GET to read surface data.', 405);
  const source = demSourceUrl(new URL(request.url).pathname);
  if (!source) return plain('Not found', 404);
  const site = request.headers.get('Sec-Fetch-Site');
  if (site != null && site !== 'same-origin') return plain('Requests must come from this workspace.', 403);
  const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('Range') ?? '');
  const start = range ? Number(range[1]) : NaN;
  const end = range ? Number(range[2]) : NaN;
  if (!range || end < start || end - start + 1 > maxDemRange) return plain('Send a byte range up to 8 MB.', 416);
  const wait = waitFor(request, limiters.dem, allClients.dem);
  if (wait) return plain(`Too many requests. Try again in ${wait} seconds.`, 429, { 'Retry-After': String(wait) });
  let upstream;
  try {
    upstream = await fetch(source, {
      method: request.method,
      headers: { Range: `bytes=${start}-${end}` },
      signal: AbortSignal.timeout(30000),
      cf: { cacheEverything: true, cacheTtl: 604800 }
    });
  } catch {
    return plain('Surface data did not respond.', 502);
  }
  // Squares over open sea have no file; S3 answers 404 or, for some keys, 403.
  if (upstream.status === 404 || upstream.status === 403) return plain('No surface data here.', 404, { 'Cache-Control': 'public, max-age=86400' });
  // A range that starts past the end of the file can't be served; say so rather than blame the bucket.
  if (upstream.status === 416) {
    const size = /^bytes \*\/\d+$/.exec(upstream.headers.get('Content-Range') ?? '');
    return plain('The byte range is past the end of the file.', 416, size ? { 'Content-Range': size[0] } : {});
  }
  // Pass on only the bytes that were asked for, so a cache that answers with another range can't feed in wrong heights.
  const returned = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(upstream.headers.get('Content-Range') ?? '');
  if (upstream.status !== 206 || !returned || Number(returned[1]) !== start ||
    Number(returned[2]) !== Math.min(end, Number(returned[3]) - 1)) return plain('Surface data could not be read.', 502);
  const headers = {
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'public, max-age=604800',
    'X-Content-Type-Options': 'nosniff'
  };
  for (const name of ['Content-Range', 'Content-Length']) {
    const value = upstream.headers.get(name);
    if (value) headers[name] = value;
  }
  return new Response(request.method === 'HEAD' ? null : upstream.body, { status: 206, headers });
}

// Whole world clue search. The browser sends a clue plan, not SPARQL: the plan is validated and compiled
// here, so this endpoint runs only clue searches on QLever and can't be used as an open SPARQL proxy.
const maxWorldBytes = 16384;

export async function worldSearch(request, { fetchImpl = fetch, limiter = limiters.world, ceiling = allClients.world } = {}) {
  if (request.method !== 'POST') return json({ error: 'Use POST to search the whole world.' }, 405);
  if (!sameOriginRequest(request)) return json({ error: 'Requests must come from this workspace.' }, 403);
  const wait = waitFor(request, limiter, ceiling);
  if (wait) {
    return Response.json({ error: `Too many whole world searches. Try again in ${wait} seconds.` }, {
      status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(wait) }
    });
  }
  const { plan } = await readJson(request, maxWorldBytes) ?? {};
  if (!plan || typeof plan !== 'object') return json({ error: 'Send a clue plan to search.' }, 400);
  try {
    return json(await runWorldSearch(plan, { fetchImpl }));
  } catch (error) {
    // QleverError carries the status to report; anything else is a plan the compiler rejected.
    return json({ error: error.message }, Number.isInteger(error.status) ? error.status : 400);
  }
}

// Adds securityHeaders to a page or file response without changing its body or status.
export function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(securityHeaders)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function handleRequest(request, env, serveAsset) {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith('/api/dem/')) return readDem(request);
  if (pathname === '/api/status') {
    if (request.method !== 'GET') return json({ error: 'Use GET to read assistant status.' }, 405);
    return json({ cloud: Boolean(env.OPENAI_API_KEY) });
  }
  if (pathname === '/api/generate') return generate(request, env);
  if (pathname === '/api/photo') return analyzePhoto(request, env);
  if (pathname === '/api/world') return worldSearch(request);
  if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
  return withSecurityHeaders(serveAsset(pathname === '/' ? '/index.html' : pathname, request.method));
}
