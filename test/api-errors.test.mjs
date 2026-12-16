import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readGenerateResponse, readPhotoResponse } from '../public/api-response.js';

const error = (message, status, headers) => Response.json({ error: message }, { status, headers });
const html = status => new Response('<!DOCTYPE html><title>Bad gateway</title>', { status, headers: { 'Content-Type': 'text/html' } });

test('a rate-limited search says how long to wait instead of calling the provider unavailable', async () => {
  const limited = () => error('Too many requests. Try again in 42 seconds.', 429, { 'Retry-After': '42' });
  await assert.rejects(() => readGenerateResponse(limited()), /^Error: Too many requests\. Try again in 42 seconds\.$/);
  await assert.rejects(() => readPhotoResponse(limited()), /^Error: Too many requests\. Try again in 42 seconds\.$/);
});

test('a search the server refuses as too long says so', async () => {
  await assert.rejects(() => readGenerateResponse(error('Provide a prompt between 1 and 600 characters.', 400)), /between 1 and 600 characters/);
  await assert.rejects(() => readGenerateResponse(error('Requests must come from this workspace.', 403)), /must come from this workspace/);
});

test('photo answers keep the server’s own refusals and hide everything else', async () => {
  await assert.rejects(() => readPhotoResponse(error('Provide a JPEG, PNG, or WebP photo.', 400)), /JPEG, PNG, or WebP/);
  await assert.rejects(() => readPhotoResponse(error('The assistant could not analyze this photo.', 422)), /could not analyze/);
  await assert.rejects(() => readPhotoResponse(error('secret detail', 500)), /^Error: The AI provider is unavailable/);
  await assert.rejects(() => readPhotoResponse(error('secret detail', 502)), /^Error: The AI provider is unavailable/);
  await assert.rejects(() => readPhotoResponse(html(502)), /^Error: The AI provider is unavailable/);
  const analysis = { status: 'analyzed', plan: { targets: [] } };
  assert.deepEqual(await readPhotoResponse(Response.json({ analysis })), analysis);
});

test('a page that is not the API’s JSON reads as unavailable, even with HTTP 200', async () => {
  // Before, the photo flow read result.analysis.status from {} and showed a raw TypeError.
  await assert.rejects(() => readPhotoResponse(html(200)), /^Error: The AI provider is unavailable/);
  await assert.rejects(() => readPhotoResponse(Response.json({})), /^Error: The AI provider is unavailable/);
});
