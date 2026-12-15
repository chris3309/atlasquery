import { aiInstructions, parsePhotoAnalysis, parseQueryIntent, photoAnalysisSchema, photoInstructions, queryIntentSchema } from '../public/query-plan.js';

const maxPromptBytes = 4096;
const maxPhotoBytes = 3_000_000;
const photoPattern = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

function json(value, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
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
  photo: createRateLimiter({ limit: 6, windowMs: 60_000 })
};

function clientKey(request) {
  return request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For')?.split(',')[0].trim() || 'local';
}

function rejectRequest(request, env, action, limiter) {
  if (request.method !== 'POST') return json({ error: `Use POST to ${action}.` }, 405);
  if (!env.OPENAI_API_KEY) return json({ error: 'Cloud generation is unavailable.' }, 503);
  if (!sameOriginRequest(request)) return json({ error: 'Requests must come from this workspace.' }, 403);
  const wait = limiter(clientKey(request));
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
  const rejected = rejectRequest(request, env, 'generate a query', limiters.generate);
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
  const rejected = rejectRequest(request, env, 'analyze a photo', limiters.photo);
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

export function handleRequest(request, env, serveAsset) {
  const { pathname } = new URL(request.url);
  if (pathname === '/api/status') {
    if (request.method !== 'GET') return json({ error: 'Use GET to read assistant status.' }, 405);
    return json({ cloud: Boolean(env.OPENAI_API_KEY) });
  }
  if (pathname === '/api/generate') return generate(request, env);
  if (pathname === '/api/photo') return analyzePhoto(request, env);
  if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
  return serveAsset(pathname === '/' ? '/index.html' : pathname, request.method);
}
