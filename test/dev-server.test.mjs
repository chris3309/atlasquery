import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { createDevHandler } from '../scripts/dev-server.mjs';

async function serve(t, worker) {
  const server = http.createServer(createDevHandler(worker, {}, 0));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return `http://localhost:${server.address().port}`;
}

test('the dev server passes the worker’s answer through', async t => {
  const origin = await serve(t, { fetch: async request => new Response(`${request.method} ${new URL(request.url).pathname}`, { status: 203 }) });
  const response = await fetch(`${origin}/api/status`);
  assert.equal(response.status, 203);
  assert.equal(await response.text(), 'GET /api/status');
});

test('a body that fails part-way ends that response instead of crashing the dev server', async t => {
  // A surface read whose upstream times out or resets mid-download errors the body stream after the
  // headers went out. With .pipe() that error had no listener and took the whole process down.
  let streams = 0;
  const origin = await serve(t, {
    fetch: async () => {
      streams++;
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
          setTimeout(() => controller.error(new DOMException('The operation timed out.', 'TimeoutError')), 20);
        }
      }), { status: 206 });
    }
  });
  const first = await fetch(`${origin}/api/dem/x.tif`);
  assert.equal(first.status, 206);
  await assert.rejects(() => first.arrayBuffer(), 'the client sees a cut-off body, not a complete one');
  const second = await fetch(`${origin}/api/dem/x.tif`);
  assert.equal(second.status, 206, 'the server still answers');
  await second.arrayBuffer().catch(() => {});
  assert.equal(streams, 2);
});

test('a client that disconnects mid-download stops the worker’s body stream', async t => {
  let cancelled;
  const stopped = new Promise(resolve => { cancelled = resolve; });
  const origin = await serve(t, {
    fetch: async () => new Response(new ReadableStream({
      pull(controller) {
        controller.enqueue(new Uint8Array(64 * 1024));
        return new Promise(resolve => setTimeout(resolve, 5));
      },
      cancel: () => cancelled(true)
    }))
  });
  const client = new AbortController();
  const response = await fetch(origin, { signal: client.signal });
  await response.body.getReader().read();
  client.abort();
  const result = await Promise.race([stopped, new Promise(resolve => setTimeout(() => resolve(false), 2000))]);
  assert.equal(result, true, 'the upstream body is cancelled, so a DEM download stops when the page goes away');
});
