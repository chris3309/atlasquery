import assert from 'node:assert/strict';
import { test } from 'node:test';
import { churchClueExample, compileQueryPlan, parsePhotoAnalysis, photoAnalysisSchema } from '../public/query-plan.js';
import { handleRequest } from '../worker/index.js';

const region = { place: ' Dinant, Namur, Belgium ', latitude: 50.26, longitude: 4.91, radius_km: 900, confidence: 'medium' };
const huy = { place: 'Huy, Liège, Belgium', latitude: 50.52, longitude: 5.24, radius_km: 0.1 };
const analysis = (overrides = {}) => JSON.stringify({
  status: 'analyzed', message: null, region,
  alternatives: [huy, { ...huy, place: '' }, { ...huy, latitude: -91 }],
  evidence: ['French-language signs', ''],
  targets: churchClueExample.targets,
  constraints: churchClueExample.constraints,
  ...overrides
});
const image = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';

test('photo analysis becomes an editable clue plan for the map around the estimate', () => {
  const result = parsePhotoAnalysis(analysis());
  assert.deepEqual(result.region, { ...region, place: 'Dinant, Namur, Belgium', radius_km: 500 });
  assert.deepEqual(result.alternatives, [{ ...huy, radius_km: 0.5 }]);
  assert.deepEqual(result.evidence, ['French-language signs']);
  assert.equal(result.plan.scope, 'viewport');
  assert.equal(result.plan.place, null);
  const { query } = compileQueryPlan(result.plan, [50.2, 4.85, 50.3, 4.95]);
  assert.match(query, /\["junction"="roundabout"\]/);
  assert.match(query, /\(\{\{bbox\}\}\)\(around\.c0:150\)\(around\.c1:300\)->\.hits;/);
});

test('photo analysis tolerates a missing estimate or landmark but validates clues', () => {
  assert.equal(parsePhotoAnalysis(analysis({ region: { ...region, place: null } })).region.place, null);
  const broken = parsePhotoAnalysis(analysis({ region: { ...region, latitude: 120 }, targets: [], constraints: [] }));
  assert.equal(broken.region, null);
  assert.deepEqual(broken.plan.targets, []);
  assert.throws(() => parsePhotoAnalysis(analysis({
    constraints: [{ ...churchClueExample.constraints[0], distance: 90, unit: 'km' }]
  })), /between 1 meter and 25 kilometers/);
  const unsupported = parsePhotoAnalysis(JSON.stringify({ status: 'unsupported', message: 'The photo shows an indoor scene.' }));
  assert.equal(unsupported.plan, null);
  assert.throws(() => parsePhotoAnalysis('{"status":"located"}'), /invalid photo analysis/);
});

test('photo endpoint validates uploads and sends the image to the configured vision model', async t => {
  const env = { OPENAI_API_KEY: 'sk-test', OPENAI_MODEL: 'text-model', OPENAI_PHOTO_MODEL: 'vision-model' };
  const post = (body, headers = {}) => handleRequest(new Request('http://localhost/api/photo', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost', ...headers }, body: JSON.stringify(body)
  }), env, () => null);
  let sent;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent = { url, body: JSON.parse(init.body) };
    return Response.json({ output: [{ content: [{ type: 'output_text', text: analysis() }] }] });
  });

  assert.equal((await post({ image: 'data:image/svg+xml;base64,PHN2Zz4=' })).status, 400);
  assert.equal((await post({ image: 'https://example.com/photo.jpg' })).status, 400);
  assert.equal((await post({ image: 'data:image/jpeg;base64,' + 'A'.repeat(3_000_000) })).status, 400);
  assert.equal((await post({ image }, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await handleRequest(new Request('http://localhost/api/photo'), env, () => null)).status, 405);
  assert.equal(sent, undefined);

  const response = await post({ image, notes: ' Taken in spring ' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).analysis.region.place, 'Dinant, Namur, Belgium');
  assert.equal(sent.url, 'https://api.openai.com/v1/responses');
  assert.equal(sent.body.model, 'vision-model');
  assert.deepEqual(sent.body.text.format.schema, JSON.parse(JSON.stringify(photoAnalysisSchema)));
  assert.deepEqual(sent.body.input[0].content, [
    { type: 'input_text', text: 'Investigator notes: Taken in spring' },
    { type: 'input_image', image_url: image, detail: 'high' }
  ]);
});
