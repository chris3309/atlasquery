import assert from 'node:assert/strict';
import { test } from 'node:test';
import { anySignal } from '../public/signals.js';
import { readGenerateResponse } from '../public/api-response.js';

test('signals combine on browsers without AbortSignal.any', () => {
  const first = new AbortController();
  const second = new AbortController();
  const combined = anySignal([first.signal, second.signal], undefined);
  assert.equal(combined.aborted, false);
  second.abort(new Error('stopped'));
  assert.equal(combined.aborted, true);
  assert.equal(combined.reason.message, 'stopped');
  first.abort();
  assert.equal(combined.reason.message, 'stopped', 'the first reason stays');

  const already = new AbortController();
  already.abort('early');
  assert.equal(anySignal([new AbortController().signal, already.signal], undefined).reason, 'early');
});

test('signals use the browser’s AbortSignal.any when it exists', () => {
  const controller = new AbortController();
  const combined = anySignal([controller.signal]);
  controller.abort();
  assert.equal(combined.aborted, true);
});

test('an HTML error page from the generation endpoint reads as unavailable, not a JSON error', async () => {
  const html = status => new Response('<!DOCTYPE html><title>502</title>', { status, headers: { 'Content-Type': 'text/html' } });
  await assert.rejects(() => readGenerateResponse(html(502)), /The AI provider is unavailable/);
  await assert.rejects(() => readGenerateResponse(html(200)), /The AI provider is unavailable/);
  await assert.rejects(() => readGenerateResponse(Response.json({ error: 'Name the place.' }, { status: 422 })), /^Error: Name the place\.$/);
  await assert.rejects(() => readGenerateResponse(Response.json({ error: 'secret detail' }, { status: 500 })), /unavailable/);
  assert.deepEqual(await readGenerateResponse(Response.json({ intent: { status: 'query' } })), { status: 'query' });
});
