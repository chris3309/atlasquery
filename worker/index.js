import { aiInstructions, parseQueryIntent, queryIntentSchema } from '../public/query-plan.js';

function json(value, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function readPrompt(request) {
  if (!request.headers.get('Content-Type')?.startsWith('application/json') || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 4096) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    const { prompt } = JSON.parse(text + decoder.decode());
    return typeof prompt === 'string' && prompt.trim() && prompt.length <= 600 ? prompt.trim() : null;
  } catch {
    return null;
  }
}

async function generate(request, env) {
  if (request.method !== 'POST') return json({ error: 'Use POST to generate a query.' }, 405);
  const apiKey = env.OPENAI_API_KEY;
  if (!apiKey) return json({ error: 'Cloud generation is unavailable.' }, 503);
  const origin = request.headers.get('Origin');
  const requestOrigin = new URL(request.url).origin;
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site' || (origin && origin !== requestOrigin)) {
    return json({ error: 'Generate requests must come from this workspace.' }, 403);
  }
  const prompt = await readPrompt(request);
  if (!prompt) return json({ error: 'Provide a prompt between 1 and 600 characters.' }, 400);
  try {
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: env.OPENAI_MODEL || 'gpt-4.1-mini',
        instructions: aiInstructions,
        input: prompt,
        max_output_tokens: 2600,
        text: { format: { type: 'json_schema', name: 'atlas_query_intent', schema: queryIntentSchema, strict: true } },
        store: false
      }),
      signal: AbortSignal.timeout(22000)
    });
    if (!response.ok) return json({ error: 'The AI provider could not complete the request.' }, 502);
    const result = await response.json();
    const reply = (result.output || []).flatMap(output => output.content || [])
      .filter(content => content.type === 'output_text').map(content => content.text).join('\n');
    if (!reply || reply.includes(apiKey)) return json({ error: 'The assistant could not interpret this search.' }, 422);
    try {
      const intent = parseQueryIntent(reply);
      if (JSON.stringify(intent).includes(apiKey)) return json({ error: 'The assistant could not interpret this search.' }, 422);
      return json({ intent });
    } catch (error) {
      return json({ error: error.message }, 422);
    }
  } catch {
    return json({ error: 'The AI provider did not respond.' }, 502);
  }
}

export function handleRequest(request, env, serveAsset) {
  const { pathname } = new URL(request.url);
  if (pathname === '/api/status') {
    if (request.method !== 'GET') return json({ error: 'Use GET to read assistant status.' }, 405);
    return json({ cloud: Boolean(env.OPENAI_API_KEY) });
  }
  if (pathname === '/api/generate') return generate(request, env);
  if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
  return serveAsset(pathname === '/' ? '/index.html' : pathname, request.method);
}
