import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../worker/index.js';

const name = 'Copernicus_DSM_COG_10_N38_00_W091_00_DEM';
const request = (path, headers = {}, method = 'GET') => new Request(`http://atlas.test${path}`, { method, headers });
const noAssets = () => new Response('asset', { status: 200 });

test('surface data is read from the Copernicus bucket by byte range', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(Uint8Array.from([7, 8, 9]), {
    status: 206, headers: { 'Content-Range': 'bytes 10-12/45284260', 'Content-Length': '3', 'Content-Type': 'image/tiff' }
  }));
  const response = await handleRequest(request(`/api/dem/${name}.tif`, { Range: 'bytes=10-12', 'Sec-Fetch-Site': 'same-origin' }), {}, noAssets);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('Content-Range'), 'bytes 10-12/45284260');
  assert.equal(response.headers.get('Content-Type'), 'application/octet-stream');
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [7, 8, 9]);
  const [url, init] = upstream.mock.calls[0].arguments;
  assert.equal(url, `https://copernicus-dem-30m.s3.amazonaws.com/${name}/${name}.tif`);
  assert.equal(init.headers.Range, 'bytes=10-12');
});

test('the surface route refuses anything but a small range of a DEM file', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 206 }));
  const status = async (...args) => (await handleRequest(request(...args), {}, noAssets)).status;
  assert.equal(await status(`/api/dem/${name}.tif`), 416, 'no range');
  assert.equal(await status(`/api/dem/${name}.tif`, { Range: 'bytes=0-' }), 416, 'open-ended range');
  assert.equal(await status(`/api/dem/${name}.tif`, { Range: 'bytes=0-9000000' }), 416, 'more than 8 MB');
  assert.equal(await status(`/api/dem/${name}.tif`, { Range: 'bytes=9-1' }), 416, 'backwards range');
  assert.equal(await status('/api/dem/other-file.tif', { Range: 'bytes=0-9' }), 404);
  assert.equal(await status(`/api/dem/${name}.tif?x=../`, { Range: 'bytes=0-9' }), 206, 'query strings do not change the file');
  assert.equal(await status(`/api/dem/${name}.tif`, { Range: 'bytes=0-9', 'Sec-Fetch-Site': 'cross-site' }), 403);
  assert.equal(await status(`/api/dem/${name}.tif`, { Range: 'bytes=0-9' }, 'POST'), 405);
  assert.equal(upstream.mock.callCount(), 1);
});

test('a missing square reads as not found, and other upstream answers as a server error', async t => {
  const answers = [404, 403, 200, 500];
  t.mock.method(globalThis, 'fetch', async () => new Response('x', { status: answers.shift() }));
  const status = async () => (await handleRequest(request(`/api/dem/${name}.tif`, { Range: 'bytes=0-9' }), {}, noAssets)).status;
  assert.equal(await status(), 404);
  assert.equal(await status(), 404);
  assert.equal(await status(), 502, 'a server that ignores the range is not passed on');
  assert.equal(await status(), 502);
});
